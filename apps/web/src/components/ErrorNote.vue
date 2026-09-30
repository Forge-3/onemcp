<script setup lang="ts">
defineProps<{ error: string | null }>();
</script>

<template>
  <div v-if="error" class="notice-err" role="alert">{{ error }}</div>
</template>
