import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    /**
     * Em desenvolvimento fora do Docker, o Vite faz o papel do NGINX: encaminha
     * a API e o tráfego do Colyseus para o realtime-server. Os mesmos prefixos
     * de infra/nginx.conf, para que o cliente não precise saber onde roda.
     */
    proxy: {
      "/api": {
        target: "http://localhost:2567",
        changeOrigin: true,
      },
      "/colyseus": {
        target: "ws://localhost:2567",
        ws: true,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
  },
});
