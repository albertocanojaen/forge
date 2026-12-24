import { queryOptions } from "@tanstack/react-query";
import { fixture as studio } from "./fixture.js";

export const workspacesQuery = queryOptions({
  queryKey: ["workspaces"],
  queryFn: () => studio.workspaces(),
});

export const healthQuery = (workspace: string) =>
  queryOptions({
    queryKey: ["health", workspace],
    queryFn: () => studio.health(workspace),
  });

export const tabsQuery = (workspace: string) =>
  queryOptions({
    queryKey: ["tabs", workspace],
    queryFn: () => studio.tabs(workspace),
  });
