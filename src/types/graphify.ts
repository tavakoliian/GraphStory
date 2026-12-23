export interface GraphNode {
  id: string;
  label: string;
  title?: string;
  community: number;
  community_name?: string;
  source_file?: string;
  file_type?: string;
  degree?: number;
  color?: {
    background?: string;
    border?: string;
  };
}

export interface GraphEdge {
  from: string;
  to: string;
  label: string;
  title?: string;
  width?: number;
  confidence?: string;
}

export interface GraphLegendItem {
  cid: number;
  color: string;
  label: string;
  count: number;
}

export interface GodNodeSummary {
  label: string;
  edges: number;
}

export interface CommunitySummary {
  cid: number;
  title: string;
  cohesion?: number;
  nodeCount: number;
  sampleNodes: string[];
}

export interface ParsedGraphReport {
  projectName: string;
  date: string;
  summaryLines: string[];
  godNodes: GodNodeSummary[];
  communities: CommunitySummary[];
  surprisingConnections: string[];
  rawMarkdown: string;
}

export interface ParsedGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  legend: GraphLegendItem[];
  report: ParsedGraphReport;
}

export interface LoadedProjectBundle {
  projectFolderName: string;
  hasGraphHtml: boolean;
  hasGraphReport: boolean;
  hasSourceCode: boolean;
  isSamplePreview?: boolean;
  graph: ParsedGraph;
  sourceFiles: Map<string, string>;
  sourceFileHandles?: Map<string, File>;
  indexedFilePaths?: string[];
  cacheFingerprint?: string;
  totalIndexedFiles: number;
  missingReason?: string;
}

export interface ProjectFeature {
  id: string;
  title: string;
  summary: string;
  category: string;
  entryNodeId: string;
  entryFile: string;
  involvedNodeIds: string[];
  involvedFiles: string[];
  outcomeSummary: string;
  domain?: string;
  source?: 'initial' | 'discovered';
}

export interface OverviewChapter {
  title: string;
  summary: string;
}

export interface ProjectAnalysisResponse {
  projectTitle: string;
  appSummary: string;
  architectureHighlight: string;
  overviewStoryScript: string;
  overviewChapters: OverviewChapter[];
  features: ProjectFeature[];
}

export type WalkthroughPhase = 'entry' | 'execution' | 'completion';

export type LineExplanationRole =
  | 'guard'
  | 'validation'
  | 'transform'
  | 'call'
  | 'state'
  | 'io'
  | 'error'
  | 'return';

export interface GlossaryItem {
  term: string;
  meaning: string;
}

export interface LineExplanation {
  lineNumber: number;
  codeLine: string;
  explanation: string;
  why?: string;
  role?: LineExplanationRole;
}

export type FlowEdgeKind = 'sequential' | 'branch' | 'error' | 'parallel' | 'return';
export type FlowLayerKind =
  | 'ui'
  | 'api'
  | 'validation'
  | 'logic'
  | 'db'
  | 'cache'
  | 'external';

export interface WalkthroughStep {
  stepIndex: number;
  phase: WalkthroughPhase;
  title: string;
  nodeId: string;
  fromNodeId?: string;
  edgeLabel?: string;
  edgeKind?: FlowEdgeKind;
  layerKind?: FlowLayerKind;
  ioHint?: string;
  inputsDetail?: string;
  whatItDoes?: string;
  challengeSolved?: string;
  outputsDetail?: string;
  whyItExists?: string;
  ifRemovedOrFails?: string;
  concreteExample?: string;
  glossary?: GlossaryItem[];
  filePath: string;
  symbolName: string;
  startLine: number;
  endLine: number;
  codeSnippet: string;
  lineExplanations: LineExplanation[];
  narration: string;
}

export interface FeatureWalkthrough {
  featureId: string;
  featureTitle: string;
  featureGoal?: string;
  analogy?: string;
  entryPointSummary: string;
  completionSummary: string;
  fullAudioScript: string;
  steps: WalkthroughStep[];
  subgraphNodes: GraphNode[];
  subgraphEdges: GraphEdge[];
}

export type { GeminiVoiceOption, OpenAiVoiceOption } from '../utils/voiceOptions';

export type VoiceOption =
  | 'Kore'
  | 'Puck'
  | 'Charon'
  | 'Zephyr'
  | 'Fenrir'
  | 'coral'
  | 'nova'
  | 'alloy'
  | 'ash'
  | 'ballad'
  | 'echo'
  | 'fable'
  | 'onyx'
  | 'sage'
  | 'shimmer'
  | 'verse';
