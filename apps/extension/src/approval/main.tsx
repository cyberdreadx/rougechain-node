import React from "react";
import ReactDOM from "react-dom/client";
import ApprovalApp from "./App";
import "@fontsource/space-grotesk/latin-400.css";
import "@fontsource/space-grotesk/latin-500.css";
import "@fontsource/space-grotesk/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "../index.css";
import "./approval.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
        <ApprovalApp />
    </React.StrictMode>
);
