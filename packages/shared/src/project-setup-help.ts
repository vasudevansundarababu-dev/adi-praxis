/**
 * E-021 help (E-012 §6: every new term explained, in plain words for a PM): the project Setup tab of a project built
 * from a template whose sections are chosen by the template. One source for the page and the Support Bot.
 */
export const PROJECT_SETUP_HELP = `PROJECT SETUP (PM, Admin). Some templates choose their own sections (for example the AML templates). A project built from one has a Setup tab: one tab for each project-level section of the template, in the template's order, with a readiness check above them. Example: an AML project shows Profiles, Rules, SOPs, Environment and data, and Rubric defaults.

SECTION KIND. What a section is: for example Rules, SOP, Profile, Test cases or Rubric. Each kind has its own screen and checks in Authoring, so a new template can arrange kinds without any change to Authoring. Only the template designer in Studio adds, removes or reorders sections; each change is a new template version.

PROJECT READINESS. The check across the project's setup sections. Each section is either done or says what it still needs, and the one to do next is marked Next. Task authoring opens when every section passes. Example: "4 of 5 sections pass. Next: SOPs."

CONFIRM A VERSION. Every save of a profile or setup section is a new version; nothing is overwritten. A version counts only once the PM or an Admin confirms it, and only the newest version can be confirmed. Tasks keep the version they were written against.

BANK PROFILE. A bank entity's operating settings for the tasks: entity, jurisdiction, currency, time zone, business calendar (weekend days and holidays), queues with their backup queues and acknowledgement targets, internal due times, who may do what, and which evidence wins when sources disagree. A task picks its profile through its Facts. Example: "Next Bank India: IN-DUTY-OFFICER, backup IN-DUTY-OFFICER-BACKUP, acknowledged within 30 minutes."

BUSINESS HOURS AND BUSINESS DAYS. Time counted on the profile's calendar: weekend days and holidays don't count. Example: "1 business day" from a Friday afternoon ends on Monday afternoon.

SOP. A standard operating procedure of the bank, uploaded in the project's SOP library (never part of the template, because SOPs are bank-specific). Each SOP has an id such as INV-01 or EDD-REQ, and every upload with the same id is its next version.

SOP LIBRARY. The project's SOPs, with each version's status. The PM or an Admin approves the newest version. Approved SOPs go out with the next Publish library revision, in the same revision as the rules, so a task pins one library revision for both. Example: "INV-01 v2, Approved, Revision 3."

PRIMARY AND CONDITIONAL SOPS. A task links one primary SOP (the procedure it follows) and the conditional SOPs it may switch to when a rule applies, from the project's approved SOPs. Whether an SOP is primary or conditional is chosen per task, not in the library. Example: primary INV-01; conditional EDD-REQ (customer facts are missing) and ROUTE-FALLBACK (the receiving queue rejects).

ENVIRONMENT AND DATA. The Studio-released environment version and dataset version the project uses. Studio qualifies and releases them; the project only binds them. When Studio sends a new dataset version it is offered here, and binding it is the PM's choice.

RUBRIC DEFAULTS. The project's pass mark and any extra critical failures, inside the scale the template declares. Every new task's rubric starts from them. Example: "4 × 25, all or zero, pass 75."

DECLARED SCALE. How the template scores a run: the number of criteria and their points, how a criterion is awarded (all or zero, weighted or anchored), the pass mark, and the critical failures that fail a case whatever the points. Set by the template designer in Studio.`;
