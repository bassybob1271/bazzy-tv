"use client";
import { createContext, useContext } from "react";
import { TeamAccess } from "@/lib/api";

/** What the person in the studio can do: the artist (owner) or a team member's access. */
export const StudioAccess = createContext<TeamAccess>("owner");
export const useStudioAccess = () => useContext(StudioAccess);
