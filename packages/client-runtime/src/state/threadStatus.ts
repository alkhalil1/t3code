import { resolveThreadConnectionStatus, type EnvironmentThreadShell } from "./models.ts";
import { hasUnseenRunFailure } from "./threadSettled.ts";

export type ThreadListStatus =
  | "connecting"
  | "reconnecting"
  | "offline"
  | "approval"
  | "input"
  | "action"
  | "request"
  | "preparing"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";

export type ThreadListStatusInput = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "runtime"
  | "blockedOnThreadWait"
  | "connectionPhase"
  | "remoteWorking"
> & {
  readonly pendingBackgroundTasks?: EnvironmentThreadShell["pendingBackgroundTasks"] | undefined;
  readonly source?: Pick<EnvironmentThreadShell["source"], "pendingRuntimeRequest"> | undefined;
};

export type ThreadUnseenCompletionInput = Pick<EnvironmentThreadShell, "latestRun"> & {
  readonly lastVisitedAt?: string | null | undefined;
  readonly source?: Pick<EnvironmentThreadShell["source"], "latestRunQuiet"> | undefined;
};

export type ThreadListRowStatusInput = ThreadListStatusInput & ThreadUnseenCompletionInput;

export type ThreadRowSignal = ThreadListStatus | "blocked" | "done";

export type ThreadRowSignalInput = ThreadListRowStatusInput & {
  readonly goal?: Pick<NonNullable<EnvironmentThreadShell["goal"]>, "status"> | null | undefined;
};

export function hasUnseenCompletion(thread: ThreadUnseenCompletionInput): boolean {
  const completedAt = thread.latestRun?.completedAt;
  if (!completedAt) return false;
  if (thread.latestRun?.status === "interrupted" || thread.latestRun?.status === "cancelled") {
    return false;
  }
  // A scheduled check that said nothing has no result to mark Done.
  if (thread.source?.latestRunQuiet === true) return false;
  const completedAtMs = Date.parse(completedAt);
  if (Number.isNaN(completedAtMs)) return false;
  if (!thread.lastVisitedAt) return false;
  const lastVisitedAtMs = Date.parse(thread.lastVisitedAt);
  if (Number.isNaN(lastVisitedAtMs)) return true;
  return completedAtMs > lastVisitedAtMs;
}

/** Input with no question to answer: the agent waits on work only the user can finish. */
export function waitsOnlyOnUserAction(
  thread: Pick<
    ThreadListStatusInput,
    "pendingSubagentRequest" | "source" | "pendingBackgroundTasks"
  >,
): boolean {
  return (
    thread.pendingSubagentRequest !== "user_input" &&
    thread.source?.pendingRuntimeRequest?.kind !== "user_input" &&
    (thread.pendingBackgroundTasks ?? []).some((task) => task.needsUserAction === true)
  );
}

export function resolveThreadRequest(thread: ThreadListStatusInput) {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return "approval";
  }
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") {
    return waitsOnlyOnUserAction(thread) ? "action" : "input";
  }
  // A guest is waiting on the owner; the agent's own requests come first.
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return "request";
  }
  return null;
}

export function resolveThreadListStatus(thread: ThreadListStatusInput): ThreadListStatus {
  const request = resolveThreadRequest(thread);
  if (request) return request;
  const connectionStatus = resolveThreadConnectionStatus(thread);
  if (connectionStatus !== null) return connectionStatus;
  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) {
    return "waiting";
  }
  if (thread.runtime?.status === "preparing") {
    return "preparing";
  }
  if (
    thread.runtime !== null &&
    ["queued", "starting", "running", "waiting"].includes(thread.runtime.status)
  ) {
    return "working";
  }
  if (thread.runtime?.status === "idle") {
    return "waiting";
  }
  if (thread.remoteWorking) return "working";
  if (thread.runtime?.status === "failed") {
    return thread.runtime.lastErrorClass === "usage_limit" ? "limited" : "failed";
  }
  return "ready";
}

/** Row status: a failure the user has already opened settles to ready, like Done. */
export function resolveThreadListRowStatus(thread: ThreadListRowStatusInput): ThreadListStatus {
  const status = resolveThreadListStatus(thread);
  // A runtime failure without a failed run has nothing to date it, so it stays.
  if (status !== "failed" || thread.latestRun?.status !== "failed") return status;
  return hasUnseenRunFailure(thread) ? status : "ready";
}

/** Reading a result clears its unread emphasis, but leaves its outcome visible. */
export function resolveThreadRowSignal(thread: ThreadRowSignalInput): ThreadRowSignal {
  const status = resolveThreadListStatus(thread);
  if (status !== "ready") return status;
  const goal = thread.goal?.status;
  if (goal === "blocked") return "blocked";
  if (goal === "usage_limited" || goal === "budget_limited") return "limited";
  if (thread.latestRun?.status === "failed") return "failed";
  if (
    thread.latestRun?.status === "completed" &&
    thread.latestRun.completedAt != null &&
    !thread.source?.latestRunQuiet &&
    goal !== "active" &&
    goal !== "paused"
  ) {
    return "done";
  }
  return "ready";
}

/** Keep a read failure visible, without obscuring a later snooze reminder. */
export function resolveThreadRowActivity(thread: ThreadRowSignalInput, woke: boolean) {
  const status = resolveThreadRowSignal(thread);
  const isUnread =
    status === "failed"
      ? thread.latestRun?.status !== "failed" || hasUnseenRunFailure(thread)
      : status === "done" && hasUnseenCompletion(thread);
  const showsWoke =
    woke && (status === "ready" || status === "done" || (status === "failed" && !isUnread));
  return { status, isUnread, showsWoke };
}

const SIGNAL_RANK: Record<ThreadRowSignal, number> = {
  approval: 0,
  input: 1,
  action: 2,
  request: 3,
  blocked: 4,
  limited: 5,
  failed: 6,
  preparing: 7,
  working: 7,
  waiting: 8,
  offline: 9,
  reconnecting: 10,
  connecting: 11,
  done: 12,
  ready: Infinity,
};

export function threadSignalRank(signal: ThreadRowSignal) {
  return SIGNAL_RANK[signal];
}

// Decorative swatches only. The name stays in the theme's readable foreground color.
const BRANCH_COLORS = [
  "#4385cf",
  "#9671d5",
  "#168d88",
  "#c5658e",
  "#779333",
  "#ce793b",
  "#587edb",
  "#2496af",
];

export function threadBranchColor(branch: string): string {
  let hash = 2166136261;
  for (let i = 0; i < branch.length; i++) {
    hash = Math.imul(hash ^ branch.charCodeAt(i), 16777619);
  }
  return BRANCH_COLORS[(hash >>> 0) % BRANCH_COLORS.length]!;
}

/** Whether a row steps back visually: it is busy, or it is read and has nothing new. */
export function shouldRecedeThreadListRow(input: {
  readonly status: ThreadRowSignal;
  readonly isUnread: boolean;
  readonly isWoke: boolean;
  readonly isActive: boolean;
  readonly isSelected: boolean;
}): boolean {
  if (
    input.isActive ||
    input.isSelected ||
    input.status === "input" ||
    input.status === "action" ||
    input.status === "request"
  ) {
    return false;
  }
  if (input.status === "preparing" || input.status === "working" || input.status === "waiting") {
    return true;
  }
  if (input.status === "ready" || input.status === "done" || input.status === "failed") {
    return !input.isUnread && !input.isWoke;
  }
  return false;
}
