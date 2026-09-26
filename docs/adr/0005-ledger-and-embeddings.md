# ADR-0005: ledger podwójnego zapisu i lokalne embeddingi (LLM poza ścieżką zaufania)

- Status: zaakceptowana (2026-09-26)

## Kontekst

Obsługujemy pieniądze klientów i wymagamy przewidywalności na potrzeby audytu. Wersja on-prem ma działać bez zewnętrznych API.

## Decyzja

1. Rozliczenia w ledgerze podwójnego zapisu (append-only, BigInt micro-units, idempotencja), z szybkimi rezerwacjami w Redis i rekoncyliacją (docs/billing.md).
2. Wyszukiwanie i wykonanie w gateway są deterministyczne. Embeddingi liczymy lokalnie (ONNX, bge-small-en-v1.5, 384 wymiary). LLM występuje wyłącznie w Connector Studio (offline, z review człowieka) i po stronie klienta (agent).

## Konsekwencje

- (+) pełna audytowalność finansowa, działanie air-gapped
- (−) mniejsza „inteligencja” rankingu niż przy rerankingu LLM. Mitygacja: zestaw eval, opcjonalny reranker cross-encoder ONNX
