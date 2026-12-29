export const SCHEDULED_FILES: readonly string[];
export function checkControlVersions(options: {
  root: string;
  slotDir?: string;
  publish?: boolean;
  log?: (message: string) => void;
}): Promise<{ schema: 1; sha: string; checkedAt: string; ok: boolean; groups: Record<string, { state: "current" | "unknown" | "drift" }> } | null>;
