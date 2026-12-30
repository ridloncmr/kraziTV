/**
 * How far past a boundary a transition, and its wait for write authority, may
 * run before the worker gives up and every viewer is disconnected. A big first
 * scan's commit holds the server's one connection for seconds, so this outlasts
 * it, yet stays inside the ten seconds a viewer holds from the join backlog
 * (ADR 0018).
 */
export const RECOVERY_TIMEOUT_MS = 8_000;
