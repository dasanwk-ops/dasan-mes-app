import React from "react";
import { createRoot } from "react-dom/client";
import App, { ShippingGroupsPreview, isShippingGroupsPreview } from "./App";
import { MixLabelPreview } from "./MixLabelControls";
import "./styles.css";

const root = createRoot(document.getElementById("root"));
const mixPreview = new URLSearchParams(window.location.search).get("preview") === "mix-labels";
root.render(mixPreview ? <MixLabelPreview /> : isShippingGroupsPreview ? <ShippingGroupsPreview /> : <App />);
