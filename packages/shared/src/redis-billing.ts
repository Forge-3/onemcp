/**
 * Redis side of billing (docs/billing.md): fast holds in Lua, outbox via a stream in the SAME script
 * (atomic: a capture can never be applied to Redis without its ledger event). The api worker posts the
 * stream to the Postgres ledger (source of truth) idempotently by txKey.
 *
 * All org keys share the hash tag `{orgId}`. Numbers are integer micros (< 2^53).
 */
export const billingKeys = {
  balance: (orgId: string) => `omcp:bal:{${orgId}}`,
  reservation: (orgId: string, id: string) => `omcp:resv:{${orgId}}:${id}`,
  expiryIndex: 'omcp:resv:expiry',
  appliedCredits: (orgId: string) => `omcp:credits:{${orgId}}`,
  /** Last reconciliation mismatch seen for an org (`redis:ledger`); a repair needs it twice in a row. */
  reconcileSuspect: (orgId: string) => `omcp:recon:{${orgId}}:suspect`,
  spendDay: (orgId: string, day: string) => `omcp:spend:{${orgId}}:d:${day}`,
  spendMonth: (orgId: string, month: string) => `omcp:spend:{${orgId}}:m:${month}`,
  keySpendDay: (orgId: string, keyId: string, day: string) =>
    `omcp:spend:{${orgId}}:kd:${keyId}:${day}`,
  keySpendMonth: (orgId: string, keyId: string, month: string) =>
    `omcp:spend:{${orgId}}:km:${keyId}:${month}`,
  idempotency: (orgId: string, key: string) => `omcp:idem:{${orgId}}:${key}`,
  expiryMember: (orgId: string, id: string) => `${orgId}|${id}`,
};

export function dayKey(d = new Date()): string {
  return d.toISOString().slice(0, 10).replace(/-/g, '');
}
export function monthKey(d = new Date()): string {
  return d.toISOString().slice(0, 7).replace(/-/g, '');
}

const FMT = `local function s(x) return string.format('%.0f', x) end`;

/** KEYS: bal. ARGV: wallet, limit, mode. Initializes the Redis mirror once (from the ledger). */
export const LUA_INIT = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
redis.call('HSET', KEYS[1], 'wallet', ARGV[1], 'held', 0, 'limit', ARGV[2], 'mode', ARGV[3])
return 1`;

/**
 * Compare-and-set of the mirrored wallet (reconciliation repair, OMCP-1004). KEYS: bal. ARGV: expected, ledger.
 * Only writes when the wallet still holds the value the reconciler observed, so a capture or credit that
 * landed in between wins and the repair is skipped instead of overwriting it. Returns 1 when repaired.
 */
export const LUA_REPAIR_WALLET = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
if redis.call('HGET', KEYS[1], 'wallet') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'wallet', ARGV[2])
return 1`;

/**
 * KEYS: bal, resv, expiryIndex, spendDay, spendMonth, keySpendDay, keySpendMonth, stream
 * ARGV: est, resvTtlMs, expireAtMs, member, dailyLimit, monthlyLimit, keyDailyLimit, keyMonthlyLimit, eventJson
 * Limits: -1 = none. Returns {'OK'} | {'NOINIT'} | {'FUNDS', available} | {'BUDGET', which}
 */
export const LUA_RESERVE = `
${FMT}
if redis.call('EXISTS', KEYS[1]) == 0 then return {'NOINIT'} end
local est = tonumber(ARGV[1])
local wallet = tonumber(redis.call('HGET', KEYS[1], 'wallet') or '0')
local held = tonumber(redis.call('HGET', KEYS[1], 'held') or '0')
local limit = tonumber(redis.call('HGET', KEYS[1], 'limit') or '0')
local available = wallet + limit - held
if available < est then return {'FUNDS', s(available)} end
local function over(key, lim)
  local l = tonumber(lim)
  if l < 0 then return false end
  return tonumber(redis.call('GET', key) or '0') + est > l
end
if over(KEYS[4], ARGV[5]) then return {'BUDGET', 'org_daily'} end
if over(KEYS[5], ARGV[6]) then return {'BUDGET', 'org_monthly'} end
if over(KEYS[6], ARGV[7]) then return {'BUDGET', 'key_daily'} end
if over(KEYS[7], ARGV[8]) then return {'BUDGET', 'key_monthly'} end
redis.call('HINCRBY', KEYS[1], 'held', est)
redis.call('HSET', KEYS[2], 'amount', s(est))
redis.call('PEXPIRE', KEYS[2], tonumber(ARGV[2]) * 10)
redis.call('ZADD', KEYS[3], ARGV[3], ARGV[4])
redis.call('XADD', KEYS[8], 'MAXLEN', '~', '1000000', '*', 'event', ARGV[9])
return {'OK'}`;

/**
 * KEYS: bal, resv, expiryIndex, spendDay, spendMonth, keySpendDay, keySpendMonth, stream
 * ARGV: actual, member, spendTtlS, captureEventJson
 * Returns {'OK'} | {'LATE'} (reservation already swept, still charged, still posted).
 */
export const LUA_CAPTURE = `
local exists = redis.call('EXISTS', KEYS[2])
if exists == 1 then
  local amount = tonumber(redis.call('HGET', KEYS[2], 'amount') or '0')
  redis.call('DEL', KEYS[2])
  if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('HINCRBY', KEYS[1], 'held', -amount) end
end
redis.call('ZREM', KEYS[3], ARGV[2])
local actual = tonumber(ARGV[1])
if actual > 0 then
  if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('HINCRBY', KEYS[1], 'wallet', -actual) end
  for i = 4, 7 do
    redis.call('INCRBY', KEYS[i], actual)
    redis.call('EXPIRE', KEYS[i], ARGV[3])
  end
end
redis.call('XADD', KEYS[8], 'MAXLEN', '~', '1000000', '*', 'event', ARGV[4])
if exists == 1 then return {'OK'} end
return {'LATE'}`;

/** KEYS: bal, resv, expiryIndex, stream. ARGV: member, releaseEventJson. Returns 1 if released. */
export const LUA_RELEASE = `
if redis.call('EXISTS', KEYS[2]) == 0 then
  redis.call('ZREM', KEYS[3], ARGV[1])
  return 0
end
local amount = tonumber(redis.call('HGET', KEYS[2], 'amount') or '0')
redis.call('DEL', KEYS[2])
if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('HINCRBY', KEYS[1], 'held', -amount) end
redis.call('ZREM', KEYS[3], ARGV[1])
redis.call('XADD', KEYS[4], 'MAXLEN', '~', '1000000', '*', 'event', ARGV[2])
return 1`;

/**
 * Apply a ledger-posted credit/debit (top-up, refund, invoice paid) to the Redis mirror exactly once.
 * KEYS: bal, appliedCredits. ARGV: txKey, delta. Returns 'OK' | 'DUP' | 'NOINIT'.
 */
export const LUA_CREDIT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 'NOINIT' end
if redis.call('SADD', KEYS[2], ARGV[1]) == 0 then return 'DUP' end
redis.call('EXPIRE', KEYS[2], 7776000)
redis.call('HINCRBY', KEYS[1], 'wallet', ARGV[2])
return 'OK'`;

/** KEYS: bal. ARGV: limit, mode. Updates credit limit / billing mode if the mirror exists. */
export const LUA_SET_LIMIT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], 'limit', ARGV[1], 'mode', ARGV[2])
return 1`;

/**
 * Multi-bucket token bucket, all-or-nothing. KEYS: buckets. ARGV: nowMs, then per bucket: capacity, refillPerMs.
 * Returns {allowed(0|1), retryAfterMs}.
 */
export const LUA_RATE_LIMIT = `
local now = tonumber(ARGV[1])
local state = {}
local retry = 0
for i, key in ipairs(KEYS) do
  local cap = tonumber(ARGV[2 + (i - 1) * 2])
  local refill = tonumber(ARGV[3 + (i - 1) * 2])
  local b = redis.call('HMGET', key, 't', 'ts')
  local tokens = tonumber(b[1]) or cap
  local ts = tonumber(b[2]) or now
  tokens = math.min(cap, tokens + math.max(0, now - ts) * refill)
  if tokens < 1 then
    local r = math.ceil((1 - tokens) / refill)
    if r > retry then retry = r end
  end
  state[i] = {tokens, cap, refill}
end
if retry > 0 then return {0, retry} end
for i, key in ipairs(KEYS) do
  local st = state[i]
  redis.call('HSET', key, 't', st[1] - 1, 'ts', now)
  redis.call('PEXPIRE', key, math.ceil(st[2] / st[3]) + 1000)
end
return {1, 0}`;
