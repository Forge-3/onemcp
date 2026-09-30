<script setup lang="ts">
import BrandMark from './BrandMark.vue';

/** Public screens (login, invitation): form column on the left, brand panel on the right (hidden < lg). */
defineProps<{ panel?: 'keys' | 'dark' }>();
const keys = [
  { x: 190, y: 110, t: 'search' },
  { x: 400, y: 110, t: 'describe' },
  { x: 610, y: 110, t: 'balance' },
  { x: 295, y: 170, t: 'shift' },
  { x: 505, y: 170, t: 'call', hot: true },
  { x: 715, y: 170, t: 'enter' },
  { x: 400, y: 230, t: 'option' },
  { x: 610, y: 230, t: 'alt' },
];
</script>

<template>
  <div class="flex min-h-screen bg-bg text-fg">
    <div class="flex w-full flex-col px-6 py-8 sm:px-12 lg:w-[640px] lg:shrink-0 lg:px-24 lg:py-12">
      <router-link to="/login" class="flex items-center gap-2.5 text-fg no-underline hover:text-fg">
        <BrandMark :size="26" />
        <span class="text-[21px] font-medium tracking-[-0.02em]">onemcp</span>
      </router-link>
      <div class="my-auto flex w-full max-w-md flex-col gap-6 py-10"><slot /></div>
      <div class="flex justify-between text-xs text-muted">
        <span>© {{ new Date().getFullYear() }} onemcp</span
        ><span>Jeden endpoint MCP, jedno saldo</span>
      </div>
    </div>

    <div
      v-if="(panel ?? 'keys') === 'keys'"
      class="relative hidden flex-1 flex-col overflow-hidden bg-accent px-16 py-14 text-white lg:flex"
    >
      <svg
        width="800"
        height="1400"
        viewBox="0 0 800 1400"
        class="absolute top-0 left-0"
        aria-hidden="true"
      >
        <g font-family="Geist Mono Variable, monospace" font-size="13" text-anchor="middle">
          <g v-for="k in keys" :key="k.t" :transform="`translate(${k.x} ${k.y})`">
            <polygon points="0,-46 80,0 0,46 -80,0" :fill="k.hot ? '#f7bd62' : '#f4f7ff'" />
            <polygon points="-80,0 0,46 0,76 -80,30" :fill="k.hot ? '#d99a3c' : '#c9d6f5'" />
            <polygon points="80,0 0,46 0,76 80,30" :fill="k.hot ? '#b97f2a' : '#9fb3ea'" />
            <text x="0" y="4" :fill="k.hot ? '#1c1e21' : '#1c3ab8'">{{ k.t }}</text>
          </g>
        </g>
        <polygon points="0,380 800,300 800,1400 0,1400" fill="#1230b0" />
      </svg>
      <div class="relative mt-auto flex flex-col gap-5">
        <div class="text-[13px] text-accent-soft">onemcp · OpenRouter dla danych</div>
        <div class="max-w-[560px] text-[40px] leading-[1.08] tracking-[-0.03em]">
          Cztery narzędzia.<br />Wszystkie źródła danych.
        </div>
        <div
          class="flex gap-8 border-t border-white/30 pt-4 font-mono text-[13px] text-accent-soft"
        >
          <span>onemcp_search</span><span>onemcp_describe</span><span>onemcp_call</span
          ><span>onemcp_balance</span>
        </div>
      </div>
    </div>
    <div
      v-else
      class="relative hidden flex-1 flex-col gap-7 bg-ink px-16 py-14 text-[#f2f3f5] lg:flex"
    >
      <slot name="panel" />
    </div>
  </div>
</template>
