import type { NextConfig } from 'next';

// `next dev` otherwise writes managed blocks into the tracked AGENTS.md router on every start.
const config: NextConfig = {
  agentRules: false,
  experimental: { agentUpgrade: false },
  // The local database package loads its platform's binary by a computed name, which the bundler cannot follow.
  serverExternalPackages: ['embedded-postgres'],
};

export default config;
