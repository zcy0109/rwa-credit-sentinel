import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import MonitorApp from "./MonitorApp";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {new URLSearchParams(location.search).get("view") === "legacy" ? <><div style={{padding:16,background:"#fff0cd",textAlign:"center"}}>原版模拟演示 · 不作为当前案件审批依据 · <a href="/">返回案件工作区</a></div><App /></> : <MonitorApp />}
  </React.StrictMode>
);
