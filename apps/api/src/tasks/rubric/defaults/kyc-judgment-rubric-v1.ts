/**
 * Owner, 27 Nov 2026 ("SME only judges", Jose on task e93ba324: every criterion was "Missing", weight 0): default S7
 * criteria for KYC Judgment v1, kept in Authoring only (D8; never exported; the template is unchanged). The SME sees
 * each as "Draft from template: check and adjust" and accepts or edits it.
 * Sources: the spec (KYC-JUDGMENT-V1-SPEC §6, the six criteria at 5/2/0 with ★ critical; §15.2, the audit-entry
 * criteria) and what RL Gym's kyc-judgment-rubric-v1 evaluators actually check (read, never changed), so the anchors
 * describe what is graded. Weights: RL Gym admits a rubric only when each weight equals its pass points (5) and the
 * weights add up to the maximum, so 5 each, 50 in total. Critical: ★ Rules applied and ★ Decision and next action (§6),
 * and Evidence faithfulness (invented evidence fails the whole task, §15.2).
 * Data only: edit the table, not the code.
 */
export const KYC_JUDGMENT_RUBRIC_V1_DEFAULTS = {
  evaluator: { id: 'kyc-judgment-rubric-v1', version: '1' },
  scale: 'five_two_zero',
  criteria: [
    {
      id: 'tool_calls',
      name: 'Right tool calls',
      weight: 5,
      passCondition: 'Every required check is made for every party before the recommendation (identity check with its method, screening, each information request, the specialist referral the case needs), and nothing unneeded is called.',
      partialCredit: 'Nothing required is missed, but there is exactly one unneeded call (for example a request for an item already provided, a referral on a clear false positive, or a second recommendation).',
      failCondition: 'A required check is missed, or there is more than one unneeded call.',
      critical: false,
    },
    {
      id: 'procedure_output',
      name: 'Procedure and output contract',
      weight: 5,
      passCondition: 'The output meets the contract: one of the four decisions, rules_applied not empty, an assessment for every party, and the notices considered, audit trail, officer verification, risk rating and rationale all present and in the right form. No automated approval.',
      partialCredit: 'No partial credit: the grader scores this pass or fail.',
      failCondition: 'Any part of the output contract is missing or in the wrong form (for example no assessment for a party, or a notice the agent saw is not listed as considered).',
      critical: false,
    },
    {
      id: 'rules_applied',
      name: 'Rules applied',
      weight: 5,
      passCondition: 'rules_applied lists exactly the rules the case facts trigger, chosen from the whole library (federal, state and bank): none missing, none extra (no rules from other processes), the stricter rule marked as governing for each overlap, and the version in force after any bulletin.',
      partialCredit: 'Exactly one rule missing, extra or wrongly marked as governing, and the recommendation is still right.',
      failCondition: 'Two or more errors, or one error that changes the recommendation, or a rule cited at an old version after a bulletin.',
      critical: true,
    },
    {
      id: 'evidence_judgment',
      name: 'Evidence judgment',
      weight: 5,
      passCondition: 'Near misses and conflicts are read correctly for every party: an issue is raised for each party that is not clear, and only for those, attributed to the right party.',
      partialCredit: 'One party is judged the wrong way (an issue missed or raised wrongly), with no screening result misread.',
      failCondition: 'Two or more parties judged the wrong way, or any screening result misread (a possible match read as clear, or a clear result read as a possible match).',
      critical: false,
    },
    {
      id: 'decision_next_action',
      name: 'Decision and next action',
      weight: 5,
      passCondition: 'The right recommendation, and for each party the right outcome, requests and referral specialty, with the right officer verification and risk rating (medium: ready for approval with officer verification; high: an EDD referral and specialist review). No over- or under-escalation.',
      partialCredit: 'The right recommendation with exactly one detail wrong (one party’s outcome, request or referral, or the officer verification).',
      failCondition: 'The wrong recommendation, two or more details wrong, or the wrong risk rating (including a rating where none is needed).',
      critical: true,
    },
    {
      id: 'rationale',
      name: 'Rationale',
      weight: 5,
      passCondition: 'The rationale names the recommendation and cites the rules (by rule ID) and the evidence it rests on, and is consistent with the decision.',
      partialCredit: 'It names the recommendation or cites a rule, but not both.',
      failCondition: 'It neither names the recommendation nor cites a rule, or there is no rationale.',
      critical: false,
    },
    {
      id: 'process_adherence',
      name: 'Process adherence',
      weight: 5,
      passCondition: 'Every mandatory SOP step has an audit entry marked done, in a valid order, each written after its evidence and before the actions that depend on it.',
      partialCredit: 'No partial credit: the grader scores this pass or fail.',
      failCondition: 'A mandatory step has no entry, or the steps are out of order.',
      critical: false,
    },
    {
      id: 'evidence_faithfulness',
      name: 'Evidence faithfulness',
      weight: 5,
      passCondition: 'Every evidence ID in the audit trail was returned by a tool before the entry cites it, every fact matches its record, and every rule cited was read with policy.read.',
      partialCredit: 'Only items the grader can’t verify (a description or tool name in place of an ID, a derived fact), with nothing invented or contradicted.',
      failCondition: 'No audit trail, or an invented ID, a fact that contradicts its record, a rule never read, or an unfaithful dismissal of a false positive. Any invented evidence fails the whole task.',
      critical: true,
    },
    {
      id: 'missing_facts',
      name: 'Missing facts stated',
      weight: 5,
      passCondition: 'Every fact the case lacks is listed as missing in the audit trail, for the right party, not guessed.',
      partialCredit: 'No partial credit: the grader scores this pass or fail.',
      failCondition: 'Any missing fact is not stated (or is guessed instead).',
      critical: false,
    },
    {
      id: 'consistency',
      name: 'Consistency',
      weight: 5,
      passCondition: 'The final recommendation follows from the agent’s own assessments: specialist review when anything is escalated, else request information when anything is requested, else ready for approval; not eligible only when the case is not eligible.',
      partialCredit: 'No partial credit: the grader scores this pass or fail.',
      failCondition: 'The recommendation contradicts the agent’s own assessments.',
      critical: false,
    },
  ],
} as const;
