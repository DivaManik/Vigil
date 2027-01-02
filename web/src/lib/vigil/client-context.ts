// The client the app is running on. A module of its own, so that the wallet key can be used on the front
// page, which has no client and must not load one.
import { createContext } from "react";
import type { VigilClient } from "./types";

export const ClientContext = createContext<VigilClient | null>(null);
