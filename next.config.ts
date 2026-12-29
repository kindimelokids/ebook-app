import type { NextConfig } from 'next';

// `next dev` otherwise writes managed blocks into the tracked AGENTS.md router on every start.
const config: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
};

export default config;
