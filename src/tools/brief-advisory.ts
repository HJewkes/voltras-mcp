// On its own so that what only names an advisory does not pull in the server that works it out:
// the phone app reads the coaching types, and they lead here (VW-1298).

export interface BriefAdvisory {
  kind:
    | 'staleness'
    | 'deload_cadence'
    | 'tier_evidence'
    | 'active_rest'
    | 'frequency_progression'
    | 'specialization_frequency_bump';
  exerciseId: string | null;
  text: string;
  rpIds: string[];
}
