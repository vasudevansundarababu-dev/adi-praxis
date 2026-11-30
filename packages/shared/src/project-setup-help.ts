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

/** E-021 §3.5 step 4: the task form built from the template's sections, for task authors (SMEs) and reviewers. */
export const TASK_SECTIONS_HELP = `TASK SECTIONS. Some templates choose their own task sections (for example the AML templates: Scenario, Facts, Primary and conditional SOPs, Decision points, Test cases, Rubric). Your task shows them in the template's order, one at a time, with Back and Next, and "Check and submit" last. A number next to a section is how many things it still needs; a tick means it is complete.

BANK PROFILE ON A TASK. In Facts you choose the bank entity the scenario happens at (for example Next Bank US). Its queues, due times, calendar and clock apply to the task. If the project manager confirms a newer version of that profile, choose it again.

PRIMARY AND CONDITIONAL SOPS ON A TASK. Choose the one procedure the task follows (primary) and the procedures the agent may switch to when a rule applies (conditional), from the SOPs the project has approved and published.

DECISION POINT. One step of the primary SOP where the agent must decide: the step, the rule that decides it, the conditional SOP it leads to, and what the agent must record. Example: "4. Decide next action · rule R-UC2-SCOPE · EDD-REQ · record the H03 request, owner and due time."

TEST CASE. One variant of the scenario the agent is run on: a base fixture from the project's dataset with one change, and its hidden expected outcome. Example: "I01-05: the receiving queue rejects the handoff."

HIDDEN EXPECTED OUTCOME. What a correct run looks like for one test case: the decision, the evidence ids, the final state of the records, the tool events in order and the critical controls. Only the grader sees it; the agent never does. Example: "route_handoff rejected, then route_handoff accepted on US-L2-OVERFLOW."

SCRIPTED TOOL OUTCOME. What the environment answers in one test case, call by call, so the case happens as you wrote it. Example: "route_handoff, call 1, returns rejected; call 2 returns accepted."

RUBRIC IN THE DECLARED SCALE. The criteria for scoring a run, in the template's scale: the number of criteria, the points of each, how each is awarded and graded, the pass mark and the critical failures. Example: "4 criteria × 25 points, all or zero, pass at 75."

VIEW AS AGENT. Shows exactly what the agent receives at the start of a run, under the template's section titles. It leaves out the test cases, their hidden outcomes, the rubric and any private field, and says what it left out. Use it to check that no answer leaks into the task.`;

/** E-021 §3.5 step 6 and the move by kind, for PMs and Admins. */
export const PROJECT_EXPORT_HELP = `PROJECT EXPORT TARGET (PM, Admin). On the Benchmark tab: the RL Gym workspace this project's approved tasks are exported to. Changing it affects only this project, and only its next export; earlier exports keep the workspace they went to. Without one, exports go to the configured workspace. Example: a rehearsal project exports to it-e2e-d84cdd91.

EXPORTED TASK CONTENT. For a template with its own sections, each approved task is exported as three parts, each with its own fingerprint (SHA-256): the task the agent works from, the test cases with their hidden outcomes (for the grader only), and the rubric. With them go the exact versions the task was written against: the library revision (rules and SOPs), the bank profile, the environment and the dataset. A task that no longer passes its checks (for example an SOP it links was withdrawn) is not sent, and the reason is shown.

MOVE TO THE NEWER VERSION (PM, Admin). On the Setup tab, when the template designer releases a newer version: content moves by section. A section that is unchanged keeps its content and confirmations; a new section starts empty (the project's readiness or each task's Submit waits for it); a removed section is kept read-only in the history. Approved tasks and earlier exports never change. The move waits while tasks are in review.`;
