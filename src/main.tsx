import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { MotionConfig } from "motion/react";
import "katex/dist/katex.min.css";
import "./index.css";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LinkBanner, PairScreen } from "./components/PairScreen";
import { getConnection, isRemote, linkState, onLinkState } from "./lib/bridge";

if (isRemote) document.documentElement.classList.add("remote");

/** Sur le téléphone : écran d'appairage tant qu'aucun PC n'est connu, puis l'app avec un bandeau de connexion. */
function Root() {
  const [state, setState] = useState(linkState());
  useEffect(() => onLinkState(setState), []);
  if (isRemote && !getConnection()) return <PairScreen />;
  return (
    <>
      <App />
      {isRemote && <LinkBanner state={state} />}
    </>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {/* Les animations Motion respectent le réglage système « réduire les animations ». */}
    <MotionConfig reducedMotion="user">
      <ErrorBoundary label="Claudio">
        <Root />
      </ErrorBoundary>
    </MotionConfig>
  </React.StrictMode>,
);
