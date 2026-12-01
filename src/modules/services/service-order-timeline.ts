import { ServiceOrderEventType, WorkflowStateCategory } from '@prisma/client';

import { round } from 'src/shared/utils/round';

/**
 * How long a service order spent in each workflow step.
 *
 * Durations are **derived**, never stored: `ServiceOrderEvent` already records every
 * state change, so the event log *is* the timeline. A `durationHours` column would be a
 * second source of truth that drifts the first time a row is fixed by hand — and orders
 * created before this feature would need a backfill. This way they simply have it.
 *
 * Pure on purpose: no Prisma, no injection. Every edge case here is about ordering and
 * nulls, which is exactly what is cheap to test without a database.
 */

const MS_PER_HOUR = 3_600_000;

/** Only these carry state, so only these open a step. */
const STATE_CHANGING_EVENTS: string[] = [
  ServiceOrderEventType.CREATED,
  ServiceOrderEventType.TRANSITION,
];

const FINAL_CATEGORIES: string[] = [
  WorkflowStateCategory.DONE,
  WorkflowStateCategory.CANCELLED,
];

export interface TimelineEventInput {
  type: string;
  toStateId: string | null;
  createdAt: Date;
}

export interface TimelineDivergenceInput {
  stateId: string;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface TimelineStateInfo {
  name: string;
  category: string;
}

export interface OrderTimingStep {
  stateId: string;
  stateName: string | null;
  category: string | null;
  enteredAt: Date;
  leftAt: Date | null;
  /** Null on a final step: an order sits in "Finalizado" forever, so it has no duration. */
  elapsedHours: number | null;
  /** Hours of `elapsedHours` spent blocked by a divergence. Never subtracted from it. */
  blockedHours: number;
  isCurrent: boolean;
}

export interface OrderTiming {
  steps: OrderTimingStep[];
  /** Creation until the order reached a final state, or until now while it is running. */
  totalHours: number | null;
  totalBlockedHours: number;
  isFinished: boolean;
}

export function buildOrderTiming(input: {
  events: TimelineEventInput[];
  divergences?: TimelineDivergenceInput[];
  states: Map<string, TimelineStateInfo>;
  now?: Date;
}): OrderTiming {
  const now = input.now ?? new Date();
  const divergences = input.divergences ?? [];

  // Anything else (COMMENT, ASSIGNED, ASSET_*, the divergence events themselves) has no
  // target state and would cut a step in half if it were counted.
  const entries = input.events
    .filter((e) => STATE_CHANGING_EVENTS.includes(e.type) && e.toStateId)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  if (entries.length === 0) {
    return {
      steps: [],
      totalHours: null,
      totalBlockedHours: 0,
      isFinished: false,
    };
  }

  const steps: OrderTimingStep[] = entries.map((entry, index) => {
    const stateId = entry.toStateId!;
    const state = input.states.get(stateId) ?? null;
    const isLast = index === entries.length - 1;
    const isFinal = !!state && FINAL_CATEGORIES.includes(state.category);
    const leftAt = isLast ? null : entries[index + 1].createdAt;

    // A final step is where the order rests, not a step it passes through: reporting 0
    // would read as "instantaneous", so it reports "not applicable" instead.
    const closedAt = isFinal ? entry.createdAt : (leftAt ?? now);

    return {
      stateId,
      stateName: state?.name ?? null,
      category: state?.category ?? null,
      enteredAt: entry.createdAt,
      leftAt,
      elapsedHours: isFinal ? null : hoursBetween(entry.createdAt, closedAt),
      blockedHours: blockedHoursIn(
        stateId,
        entry.createdAt,
        closedAt,
        divergences,
        now,
      ),
      isCurrent: isLast,
    };
  });

  const lastStep = steps[steps.length - 1];
  const isFinished = lastStep.elapsedHours === null;

  return {
    steps,
    totalHours: hoursBetween(
      steps[0].enteredAt,
      isFinished ? lastStep.enteredAt : now,
    ),
    totalBlockedHours: round(
      steps.reduce((sum, step) => sum + step.blockedHours, 0),
      1,
    ),
    isFinished,
  };
}

/** Hours a divergence overlapped this step's window. */
function blockedHoursIn(
  stateId: string,
  from: Date,
  to: Date,
  divergences: TimelineDivergenceInput[],
  now: Date,
): number {
  const total = divergences
    .filter((d) => d.stateId === stateId)
    .reduce((sum, d) => {
      // Clamped to the step rather than taken whole: a divergence resolved after the
      // order already moved on must not inflate the step it was raised in.
      const start = Math.max(d.createdAt.getTime(), from.getTime());
      const end = Math.min((d.resolvedAt ?? now).getTime(), to.getTime());
      return sum + Math.max(0, end - start);
    }, 0);

  return round(total / MS_PER_HOUR, 1) ?? 0;
}

function hoursBetween(from: Date, to: Date): number {
  return (
    round(Math.max(0, to.getTime() - from.getTime()) / MS_PER_HOUR, 1) ?? 0
  );
}

/** How long a single divergence lasted, for the divergence list itself. */
export function divergenceDurationHours(
  divergence: { createdAt: Date; resolvedAt: Date | null },
  now: Date = new Date(),
): number {
  return hoursBetween(divergence.createdAt, divergence.resolvedAt ?? now);
}
