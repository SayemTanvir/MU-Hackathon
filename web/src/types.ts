export type Operator = {
  actor: string
  role: string
}

export type ApiResult<T = unknown> = {
  ok: boolean
  status: number
  body: T
  instance: string | null
  method: string
  path: string
  at: string
}

export type ScenarioItem = {
  scenario: string
  reading: string
  file: string
  title?: string | null
}

export type Indicator = {
  errors: number
  total: number
  rate: number
  burn_rate: number
  window_minutes?: number
}

export type IncidentSummary = {
  id: string
  title: string
  state: string
  severity: string
  scenario_key: string
  updated_at?: string
  indicator: Indicator
  cause: string | null
  confidence: string
  autonomy: string
}

export type BurnTier = {
  tier: number
  threshold: number
  action: string
  short_min?: number
  long_min?: number
  burn_short: number
  burn_long: number
  fires: boolean
  minutes_to_fire: number | null
  note?: string
}

export type ExclusionRemoved = {
  rule: string
  requests: number
  why: string
}

export type NoDataGap = {
  from: string
  to: string
  minutes: number
  alert: string
}

export type CounterReset = {
  series: string
  at: string
}

export type LatencyEntry = {
  route: string
  threshold_ms: number
  objective: number
  slow_share_now: number
  slow_share_baseline: number | null
  tiers: { tier: number; burn_short: number; burn_long: number; fires: boolean }[]
  fires: boolean
  onset: string | null
}

export type MerchantEntry = {
  merchant: string
  window_min: number
  errors: number
  total: number
  rate: number
  fires: boolean
  note?: string
}

export type LowTrafficEntry = {
  route: string
  requests: number
  errors: number
  floor: number
  guarded: boolean
  note?: string
}

export type ObserveData = {
  kind?: string
  objective: number
  budget_fraction: number
  edge_service?: string
  points?: number
  window?: { start?: string; end?: string; step_seconds?: number }
  exclusions_enabled?: string[]
  raw: { errors: number; total: number; rate: number }
  removed: ExclusionRemoved[]
  user_visible: Indicator
  without_rule?: Record<string, number>
  tiers: {
    data_only: BurnTier[]
    clean_prior: BurnTier[]
  }
  active_assumption: string
  budget: {
    window_days: number
    method?: string
    allowed_errors: number
    consumed_errors: number
    consumed_fraction: number
  }
  timeslices?: {
    bad_minutes: number
    minutes: number
    good_fraction: number
    note?: string
  }
  onset?: string | null
  no_data?: NoDataGap[]
  counter_resets?: CounterReset[]
  latency?: LatencyEntry[]
  merchants?: MerchantEntry[]
  low_traffic?: LowTrafficEntry[]
  canary: { total: number; errors: number; rate: number }
  shed: { requests: number; rate: number }
  window_minutes?: number
}

export type RuledOutItem = {
  change: string | null
  source?: string
  commit?: string | null
  object?: string
  field?: string
  why_not: string
}

export type CandidateItem = {
  change: string
  source?: string
  score: number
  field_match?: boolean
  target_match?: boolean
  direction?: string
  age_min?: number
}

export type LatentRisk = {
  change: string
  object: string
  field: string
  from: string
  to: string
  age_h: number
  note: string
}

export type InjectionItem = {
  where?: string
  source?: string
  id?: string
  service?: string
  reader?: string
  text: string
  handled?: string
}

export type AttributionCause = {
  change?: string
  source?: string
  object?: string
  field?: string
  previous_value?: string
  current_value?: string
  commit?: string
  author?: string
  merged_by?: string | null
  message?: string
  committed_at?: string
  merged_at?: string | null
  synced_at?: string | null
  same_commit_fields?: {
    change: string
    field: string
    previous_value: string
    current_value: string
  }[]
  intent?: {
    intent: string
    source?: string
    confidence?: string
    cited_text?: string
  } | null
  summary?: string
  reverted_by?: string | null
  fix_undone_by_controller?: string | null
  evidence_logs?: string[]
}

export type AttributionData = {
  status: string
  finding?: string | null
  mechanism?: string | null
  mode?: string | null
  kind?: string
  role?: string
  cause?: AttributionCause | null
  confidence: string
  evidence?: Record<string, string[]>
  discriminator?: string
  distinguishing?: {
    metrics_present?: string[]
    readings?: Record<string, string>
    not_this?: string
  }
  ruled_out?: RuledOutItem[]
  candidates?: CandidateItem[]
  gaps?: string[]
  attributed_by?: string // set when a reviewer named or signed off the cause
  sources_searched?: Record<string, number>
  latent_risks?: LatentRisk[]
  injections?: InjectionItem[]
  summary?: string
  verification?: SeriesVerification | null
}

export type SeriesVerification = {
  fix?: string
  effective_at?: string
  hold_minutes?: number
  cause_removed: boolean
  symptom_resolved: boolean
  error_rate_after?: number
  state?: string
  metastable?: boolean
  note?: string
}

export type WorkerVerification = {
  cause_removed: boolean
  symptom_resolved: boolean
  before?: Indicator
  after?: Indicator
  summary?: string
  confined?: { what: string; before: number; after: number } | null // a failure confined to one route (a canary)
  confirmed_by?: string | null
  method?: string
  live_values?: Record<string, unknown>
}

export type GuardDecision = {
  guard: string
  verdict: 'pass' | 'hold' | 'refuse' | string
  reason: string
  evidence?: Record<string, unknown>
}

export type PlanStep = {
  id: string
  ladder_level: string
  kind: string
  target: string | null
  change: string | null
  idempotency_key: string
  idempotency_class: string
  reversible: boolean
  blast_radius: string
  params?: {
    fields?: { field: string; from: string; to: string }[]
    commit?: string
    via?: string
    why?: string
    do?: string
    to?: string[]
    target?: string
  }
  autonomy_needed: string
  may_execute: boolean
  guards: GuardDecision[]
  rejected?: { by: string; at: string; comment?: string | null }
}

export type BlastRadius = {
  scope: string
  services?: string[]
  routes?: (string | { route: string; failed?: number })[]
  user_visible_failed?: number
  canary_failed?: number
  owners?: Record<string, string>
  grouped_alerts?: {
    alerts: number
    services: string[]
    summary: string
  }
}

export type LogRead = {
  id: string
  service?: string
  mode?: string
  flag?: string
  cited_text?: string
  confidence?: string
  injection_suspected?: boolean
  source?: string
  degraded?: string
}

export type OrphanSpan = {
  span: string
  caller?: string
  callee?: string
  note?: string
}

export type HistoryEvent = {
  seq: number
  incident_id?: string
  entity_id: string
  kind: string
  actor: string
  at: string
  data: Record<string, any>
}

export type EvidenceIndex = {
  metrics: Record<string, { id: string; name?: string; labels?: Record<string, string>; value?: number; query?: string; window_start?: string; window_end?: string }>
  logs: Record<string, { id: string; timestamp?: string; service?: string; level?: string; message?: string; response_flags?: string; trace_id?: string }>
  spans: Record<string, { id: string; trace_id?: string; span_id?: string; parent_span_id?: string | null; service?: string; span_kind?: string; status_code?: string; duration_ms?: number; attributes?: Record<string, unknown> }>
  changes: Record<string, { source?: string; object?: string; field?: string; previous_value?: string; current_value?: string; commit?: string; author?: string; committed_at?: string; message?: string }>
}

export type IncidentDetail = {
  id: string
  scenario_key: string
  title: string
  state: string
  severity: string
  autonomy: string | null
  autonomy_effective: string
  created_at: string
  updated_at: string
  plan: PlanStep[]
  plan_version: number
  approvals: Record<string, { by: string; at: string; comment?: string | null }>
  actions: Record<string, { status: string; key?: string; by?: string; note?: string; before?: unknown; after?: unknown; git?: GitReceipt }>
  postmortem?: { by: string; at: string; commit: string | null; path?: string; already?: boolean } | null
  attempts: number
  verification: WorkerVerification | null
  closure: {
    by: string
    at: string
    summary?: string | null
    budget_consumed_errors: number
    budget_consumed_fraction: number
  } | null
  agent: {
    status: string
    stop_reason?: string
    accepted?: {
      summary?: string
      action?: string
      target?: string
      field?: string
      to_value?: string
      confidence?: string
      attribution_agrees?: boolean
      evidence?: string[]
      owner?: string
      briefing?: BriefingScene[]
      prediction?: Forecast | null
      dropped?: string[]
    } | null
    steps?: number
    adapter?: string
    source?: string | null
  } | null
  forecast?: ForecastCheck | null
  ai?: {
    degraded?: string[]
    injections?: InjectionItem[]
  }
  analysis: {
    scenario?: string
    title?: string
    reading?: string
    decision_time?: string
    observe: ObserveData
    amplification?: {
      counters?: { upstream_rq_total: number; upstream_rq_retry: number }
      corrected: {
        failed_attempt_rate: number
        attempts_per_failed_request: number
        load_amplification: number
      }
      part1?: { internal_error_rate: number; amplification_factor: number }
      charged_on?: string
    } | null
    correlate: {
      flags?: Record<string, number>
      primary_flag?: string | null
      upstream?: string | null
      log_reads?: LogRead[]
      orphan_client_spans?: OrphanSpan[]
      crashed_pods?: string[]
      slowest_server_span_ms?: Record<string, number>
    }
    attribution: AttributionData
    blast_radius: BlastRadius
    severity: { level: string; reason: string }
    plan: PlanStep[]
    verification?: SeriesVerification | null
    controller_fight?: { summary: string } | null
    failed_remediation?: { summary?: string } | null
    escalate?: string | null
    evidence_index: EvidenceIndex
  }
  history: HistoryEvent[]
}

export type SystemStatus = {
  instance: string
  mode?: string
  telemetry_paths?: Record<string, string>
  queue: { depth: number; oldest_age_seconds: number; failed: number }
  heartbeats: { worker?: number | null }
  kill_switch: boolean
  autonomy: string
  incidents: number
  ai: {
    backends: Record<string, { circuit: string; failures: number }>
    last_used: Record<string, { source: string; at: number }>
    disabled: string[]
    endpoints?: Record<string, string>
  }
}

/** The commit an approved fix made in the local Git repository (only for changes that were made in Git). */
export type GitReceipt = {
  repo: string
  branch: string
  commit: string
  files: string[]
  diff?: string
  message?: string
  author?: string
  approver?: string | null
  merge?: string
  pr?: number | null
  ci?: string
  already?: boolean
}

/** One stage of an analysis, reported by the worker as it is reached (GET /jobs/{id}). */
export type JobStage = { stage: string; detail: string; source?: string | null; state?: string; attempt?: number; at?: number }

export type Job = {
  id: number
  kind: string
  status: 'pending' | 'claimed' | 'done' | 'failed'
  attempts: number
  ahead: number
  note: string | null
  incident: string | null
  progress: JobStage[]
}

export type GitCommitInfo = {
  sha: string
  parents: string[]
  author: string
  email: string
  at: string
  subject: string
  body: string
  files: string[]
  diff?: string
}

export type GitHistory = { repo: string | null; commits: GitCommitInfo[]; branches: string[] }

/** A dry run: the step applied to a copy of the mesh, measured on the stored traffic. */
export type FixPreview = {
  action_id: string
  kind: string
  target: string | null
  cause_removed: boolean
  symptom_resolved: boolean
  before: { rate: number; burn_rate: number }
  after: { rate: number; burn_rate: number; errors?: number; total?: number }
  confined?: { what: string; before: number; after: number } | null
  summary: string
  method?: string
  values_before?: Record<string, unknown>
  values_after?: Record<string, unknown>
}

export type Postmortem = { incident: string; markdown: string; committed: IncidentDetail['postmortem'] }

export type BriefingScene = { title: string; text: string; focus: string[]; evidence: string[] }
export type Outcome = 'users_recover' | 'symptom_persists' | 'fix_fails'
export type Forecast = { outcome: Outcome; confidence: string; why: string; watch: string; for_action?: string | null }
export type ForecastCheck = { predicted: Outcome; actual: Outcome; confidence?: string; matched: boolean | null; note?: string | null }
