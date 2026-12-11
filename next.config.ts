import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Solo página estática por ahora (REG-47). Sin API, sin BD, sin diseño.
  poweredByHeader: false,
  // AGENTS.md es un archivo de gobierno curado por el equipo. Evitamos que
  // `next dev`/`next build` lo muten automáticamente (bloques managed de
  // Next.js), para mantener el árbol limpio y las builds reproducibles.
  agentRules: false,
  experimental: {
    agentUpgrade: false,
  },
};

export default nextConfig;
