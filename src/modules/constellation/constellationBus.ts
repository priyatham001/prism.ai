export type ConstellationAgentId = 'security' | 'performance' | 'quality' | 'coordinator';

export type ConstellationAgentStatus =
  | 'idle'
  | 'active'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'skipped';

export type ConstellationAgentSnapshot = Record<ConstellationAgentId, ConstellationAgentStatus>;

export interface ConstellationRuntimeState {
  aiThinking: boolean;
  analyzingCode: boolean;
  agentStates: ConstellationAgentSnapshot;
}

export type ConstellationEvent =
  | { type: 'typing'; x?: number; y?: number }
  | { type: 'send_message'; x?: number; y?: number }
  | {
      type: 'upload_reaction';
      x?: number;
      y?: number;
      kind?: 'file' | 'zip' | 'folder' | 'github' | 'paste';
    }
  | { type: 'agent_pulse'; agent: ConstellationAgentId; status: ConstellationAgentStatus };

type EventListener = (event: ConstellationEvent) => void;
type StateListener = (state: ConstellationRuntimeState) => void;

const DEFAULT_AGENT_STATES: ConstellationAgentSnapshot = {
  security: 'idle',
  performance: 'idle',
  quality: 'idle',
  coordinator: 'idle',
};

let currentState: ConstellationRuntimeState = {
  aiThinking: false,
  analyzingCode: false,
  agentStates: { ...DEFAULT_AGENT_STATES },
};

const eventListeners = new Set<EventListener>();
const stateListeners = new Set<StateListener>();

export function getConstellationState(): ConstellationRuntimeState {
  return currentState;
}

export function emitConstellationEvent(event: ConstellationEvent): void {
  for (const listener of eventListeners) {
    try {
      listener(event);
    } catch {
      // Never let visual listeners disrupt chat or upload execution
    }
  }
}

export function updateConstellationState(partial: {
  aiThinking?: boolean;
  analyzingCode?: boolean;
  agentStates?: Partial<ConstellationAgentSnapshot>;
}): void {
  const nextAgents: ConstellationAgentSnapshot = partial.agentStates
    ? {
        ...currentState.agentStates,
        ...partial.agentStates,
      }
    : currentState.agentStates;

  const nextAiThinking =
    typeof partial.aiThinking === 'boolean' ? partial.aiThinking : currentState.aiThinking;
  const nextAnalyzingCode =
    typeof partial.analyzingCode === 'boolean'
      ? partial.analyzingCode
      : currentState.analyzingCode;

  if (
    nextAiThinking === currentState.aiThinking &&
    nextAnalyzingCode === currentState.analyzingCode &&
    nextAgents.security === currentState.agentStates.security &&
    nextAgents.performance === currentState.agentStates.performance &&
    nextAgents.quality === currentState.agentStates.quality &&
    nextAgents.coordinator === currentState.agentStates.coordinator
  ) {
    return;
  }

  const prevAgents = currentState.agentStates;
  currentState = {
    aiThinking: nextAiThinking,
    analyzingCode: nextAnalyzingCode,
    agentStates: nextAgents,
  };

  for (const listener of stateListeners) {
    try {
      listener(currentState);
    } catch {
      // Ignore visual state listener errors
    }
  }

  // Emit subtle edge pulse when a backend agent changes status
  const ids: ConstellationAgentId[] = ['security', 'performance', 'quality', 'coordinator'];
  for (const id of ids) {
    if (prevAgents[id] !== nextAgents[id] && nextAgents[id] !== 'idle') {
      emitConstellationEvent({ type: 'agent_pulse', agent: id, status: nextAgents[id] });
    }
  }
}

export function subscribeConstellationEvents(listener: EventListener): () => void {
  eventListeners.add(listener);
  return () => {
    eventListeners.delete(listener);
  };
}

export function subscribeConstellationState(listener: StateListener): () => void {
  stateListeners.add(listener);
  listener(currentState);
  return () => {
    stateListeners.delete(listener);
  };
}

export function getElementCenterCoords(el: Element | null | undefined): {
  x?: number;
  y?: number;
} {
  if (!el || typeof el.getBoundingClientRect !== 'function') return {};
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return {};
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}
