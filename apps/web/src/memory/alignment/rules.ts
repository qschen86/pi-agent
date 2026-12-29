/**
 * 记忆对齐的规则筛查：平台强约束里能用代码查的，先用代码查 runtime 记忆（不花钱、不送模型）。
 * 规则只在平台有一条挂着同名代码规则的强约束时才启用——标准答案永远来自平台条目。
 */
import type { PlatformStatement, RuntimeStatement } from './types.js';

export interface AlignRule {
  /** 对应平台强约束挂的代码规则 id（packages/runtime-sessions/src/memory-rules/） */
  ruleId: string;
  /** 这句 runtime 记忆和平台说法相反时返回原因；没问题返回 null */
  check(text: string): string | null;
}

/** 旧入口域名本体（不误伤 console.example.com、xxxprimary.example.com） */
const OLD_HOST = /(?<![\w.-])gui\.harness\.fund(?![\w-]|\.\w)/i;
/** 同一句在讲「旧的 / 不再用 / 已迁移」：这是和平台一致的说法 */
const EXPLAIN = /(不再|不用|不使用|不要用|别用|勿用|禁止|弃用|废弃|停用|下线|移除|删除|去掉|替换|代替|替代|改为|改成|换成|切换|迁移|旧|原来|原先|原本|以前|之前|曾经|不得|deprecated|legacy|instead|no longer|replace|migrat|old)/i;

export const ALIGN_RULES: readonly AlignRule[] = [
  {
    ruleId: 'entry-domain',
    check(text) {
      if (!OLD_HOST.test(text)) return null;
      if (EXPLAIN.test(text)) return null;
      return '还把旧入口 primary.example.com 当成在用的入口 / 验收地址；平台要求一律用 console.example.com';
    }
  }
];

export interface RuleHit { rule: AlignRule; platform: PlatformStatement; item: RuntimeStatement; reason: string }

/** 对每条 runtime 记忆跑启用了的规则。 */
export function ruleHits(platform: readonly PlatformStatement[], runtime: readonly RuntimeStatement[], rules: readonly AlignRule[] = ALIGN_RULES): RuleHit[] {
  const active = rules.map(rule => ({ rule, platform: platform.find(p => p.ruleId === rule.ruleId) })).filter((x): x is { rule: AlignRule; platform: PlatformStatement } => !!x.platform);
  const out: RuleHit[] = [];
  for (const item of runtime) for (const { rule, platform: p } of active) {
    const reason = rule.check(item.text);
    if (reason) out.push({ rule, platform: p, item, reason });
  }
  return out;
}
