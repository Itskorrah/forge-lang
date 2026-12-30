import type { InspectorHost } from '../inspectorContract';

let activeHost: InspectorHost | null = null;

/**
 * Registers the IDE shell callbacks so Explorer and Debugger panels can open
 * source files and switch focus between panels.
 */
export function setInspectorHost(host: InspectorHost): void {
  activeHost = host;
}

export function getInspectorHost(): InspectorHost | null {
  return activeHost;
}
