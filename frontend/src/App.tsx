import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { BattlePage } from "./pages/BattlePage.js";
import { HomePage } from "./pages/HomePage.js";

/**
 * Roteamento da PoC.
 *
 * `/battles/:battleId` é a URL estável da batalha (RF-02). O `battleId` é a
 * única identidade na rota: `roomId` e token de reconexão nunca aparecem aqui
 * (PRD 7.5).
 */
export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/battles/:battleId" element={<BattlePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}
