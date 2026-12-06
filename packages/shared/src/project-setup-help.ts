/**
 * E-021 / E-022 help (E-012 §6: every new term explained, in plain words). One source for the pages and the Support Bot.
 * Written for the offline bot too: plain banking words for SMEs (no system words such as queue, grader or lower-case
 * "ids"), and wording that does not compete with other pages' paragraphs for the bot's real questions.
 */
export const PROJECT_SETUP_HELP = `PROJECT SETUP (PM, Admin). Some templates choose their own sections (for instance the AML templates). A project built from one has a Setup tab: one tab for each project-level section of the template, in the template's order, with a readiness summary above them. For instance, an AML project lists Profiles, Rules, SOPs, Environment and data, and Rubric defaults.

SECTION KIND. What a section is: for instance Rules, SOP, Profile, Test cases or Rubric. Each kind has its own screen in Authoring, so a new template can arrange kinds without any change to Authoring. Only the template designer in Studio adds, removes or reorders sections; each change is a new template version.

PROJECT READINESS. The summary across the project's setup sections. Each section is either done or says what it still needs, and the one to do next is marked Next. Task authoring opens when every section passes; until then the project's tasks are read-only for their authors. For instance: "4 of 5 sections pass. Next: SOPs."

CONFIRM A VERSION. Every save of a profile or setup section is a new version; nothing is overwritten. A version counts only once the PM or an Admin confirms it, and only the newest version can be confirmed. Tasks keep the version they were written against.

OPERATING PROFILE. A bank entity's operating settings for the tasks: entity, jurisdiction, currency, time zone, business calendar (weekend days, working hours and holidays), work queues with their backup queues and acknowledgement targets, internal due times, who may do what, and which evidence wins when sources disagree. A template may name parts of the profile on its profile section; those named as seen by the agent (for instance the calendar or who may do what) are shown to the agent, the others are not. Other settings for the whole project are their own project section. A task picks its profile through its Facts.

BUSINESS HOURS AND BUSINESS DAYS. Time counted on the profile's calendar: only the working hours of working days count. For instance, "1 business day" from a Friday afternoon ends on Monday afternoon.

SOP. A standard operating procedure of the bank, uploaded in the project's SOP library (never part of the template, because SOPs are bank-specific). Each SOP has an identifier such as INV-01 or EDD-REQ, and every upload with the same identifier is its next version.

SOP LIBRARY. The project's SOPs, with each version's status. The PM or an Admin approves the newest version. Approved SOPs go out with the next Publish library revision, in the same revision as the rules, so a task pins one library revision for both. For instance: "INV-01 v2, Approved, Revision 3."

PRIMARY AND CONDITIONAL SOPS. A task links one primary SOP (the procedure it follows) and the conditional SOPs it may switch to when a rule applies, from the project's approved SOPs. Whether an SOP is primary or conditional is chosen per task, not in the library.

ENVIRONMENT AND DATA. The Studio-released environment version and dataset version the project uses. Studio qualifies and releases them; the project only binds them. The environment must be the template's own. When Studio sends a new dataset version it is offered here, and binding it is the PM's choice.

REGULATIONS. The regulations behind the bank's rules, kept apart from the rules themselves. For each one: an id of your choosing (for example US-BSA-SAR), its citation and title, jurisdiction (an ISO code such as US or IN), version ("current" or a year), when it takes effect (a date or a note such as "case-date specific"), issuer, status and source. Upload or paste its text (it is held like a policy document, but not listed with the bank's documents), or mark it "by reference" when only its source is given. Save as a version, then confirm it. A bank rule's Library details can then name the regulation it implements, among the confirmed ones. The regulations reach the agent once you publish a library revision on the Policy page: the section is done when the newest published revision carries them.

TABLE. A setup section with fixed columns that the template sets, such as an escalation matrix (code, trigger, condition, route to, urgency, due within, who decides, conditional SOP). You add the project's rows: search, "Add a row", Edit or Remove a row, 10 rows a page. The first column is each row's key, so it is filled in and different on every row. Save as a version, then confirm it, as with every setup section. Once you publish a library revision with it confirmed (Policy page, Publish library revision), the agent can read the table while it works. A table with no confirmed version stops the library from being published.

RUBRIC DEFAULTS. The project's pass mark and any extra critical failures, inside the scale the template declares. Every new task's rubric starts from them. When the template says how each of its critical failures is checked, the project adds none. For instance: "4 × 25, all or nothing, pass 75."

DECLARED SCALE. How the template scores a run: the number of criteria and their points, whether a criterion is all or nothing or anchored at three levels, the pass mark in points, and the critical failures that fail a case whatever the points. A critical failure can also say, in one plain sentence, how it is checked. Set by the template designer in Studio.`;

/** E-021 §3.5 step 4: the task form built from the template's sections, for task authors (SMEs) and reviewers. */
export const TASK_SECTIONS_HELP = `TASK SECTIONS. Some templates choose their own task sections (for instance the AML templates: Scenario, Facts, Primary and conditional SOPs, Decision points, Test cases, Rubric). Your task shows them as tabs, in the template's order. Each tab has a mark: an empty circle (not started), a half circle (in progress), a tick (complete) or "!" (the last Run checks found a problem there). Each tab starts with its instruction; Save keeps your work as a draft (it also saves by itself), and "Next" opens the next tab. Run checks and Submit stay at the top of every tab; Submit opens when every tab is complete. Fields and tabs the agent never sees, such as the test cases and the rubric, are marked "Grader only". Until the project manager finishes the project's setup, your task is read-only.

STARTING POINT. On the Task tab, the work item your task starts from: the bank, the case you picked on the Cases tab and, when the project's data gives them, details such as the alert, the scenario and the review window. You don't type these: they come from the project and its data. If the project has more than one bank, you choose the bank here.

THE AGENT'S ANSWER. What the agent's final answer holds and the values it may use, shown read-only on the Cases tab. You give each case's expected values in the case itself.

HELP (AI). The Help (AI) button opens Help on the tab you are on: it starts from that tab's instruction, explains and gives examples, and never changes your work.

BANK PROFILE ON A TASK. The bank entity the scenario happens at (for instance Next Bank US). When the project has one bank, the task takes it; otherwise you choose it (in Facts, or on the Task tab's Starting point). Its routing, due times, calendar and clock apply to the task. If the project manager confirms a newer version of that profile, choose it again.

APPLICABLE RULES ON A TASK. On the Applicable rules tab you pick the project's published rules that apply to the task, from its library revision. Each rule's ID, version, source and quotation are filled in and can't be changed; you write what it applies to, why it applies (required) and any exception. When the template has this tab, a decision point can only name one of these rules. The agent sees which rules apply (ID, version, source and quotation), not your notes, unless the template says otherwise.

PRIMARY AND CONDITIONAL SOPS ON A TASK. Choose the one procedure the task follows (primary) and the procedures the agent may switch to when a rule applies (conditional), from the SOPs the project has approved and published.

DECISION POINT. One step of the primary SOP where the agent has a choice to make: the step, the rule that settles it, the conditional SOP it leads to, and what the agent must record. For instance: "4. Next action · rule R-UC2-SCOPE · EDD-REQ · record the H03 request, owner and due time."

TEST CASE. One variant of the scenario the agent is run on: a starting case from the project's data with one change, and its hidden expected outcome. For instance: "I01-05: the receiving team rejects the handoff."

HIDDEN EXPECTED OUTCOME. What a correct run looks like for one test case: the outcome, the evidence references, the final state of the records (each record found by its fields), the system actions in order (with what each must return, when that matters), the rules and SOPs that apply, and which of the rubric's critical failures the case is built to test. It is used only to score the run; the agent never sees it. For instance: "routing returns rejected, then routing to the backup returns accepted."

SCRIPTED SYSTEM RESPONSES. What the simulated systems answer in one test case, call by call, so the case happens as you wrote it. For instance: "routing, first call, rejected; second call, accepted." Each action must be one of the template's tools.

RUBRIC IN THE TEMPLATE'S SCALE. How a run is scored, in the template's scale: the number of criteria, the points of each, whether each is all or nothing or anchored at three levels, how it is scored, the pass mark and the critical failures (each with how it is detected). Where the template says how one of its critical failures is checked, that sentence is shown and cannot be changed; where it says so for all of them, a task adds no critical failures of its own. For instance: "4 criteria × 25 points, all or nothing, pass at 75."

VIEW AS AGENT. Displays exactly what the agent receives at the start of a run, under the template's section titles. It leaves out the test cases, their hidden outcomes, the rubric and any private field, and says what it left out. Use it to make sure no answer leaks into the task.

EDGE-CASE REQUEST. When the project's data has no starting case for one you need, ask Studio for one from the Test cases section ("Ask Studio for one"): say what the case is and, if you can, give an instance. It goes straight to Studio. Studio adds it as a new variant and publishes a new version of the data; nothing needs rebuilding. Once your project manager binds that version, add the case and its hidden outcome to your task.`;

/** E-021 §3.5 step 6, the move by kind and E-022 §3, for PMs and Admins. */
export const PROJECT_EXPORT_HELP = `PROJECT EXPORT TARGET (PM, Admin). On the Benchmark tab: the RL Gym workspace this project's approved tasks are exported to. Changing it affects only this project, and only its next export; earlier exports keep the workspace they went to. Without one, exports go to the configured workspace. For instance, a rehearsal project exports to it-e2e-d84cdd91.

EXPORTED TASK CONTENT. For a template with its own sections, each approved task is exported as three parts, each with its own fingerprint (SHA-256): the task the agent works from, the test cases with their hidden outcomes (scoring only), and the rubric. With them go the exact versions recorded when the task was approved: the library revision (rules and SOPs), the operating profile, the environment and the dataset. A task that no longer passes its own versions is not sent, and the reason is given; a newer library revision the task was not written against is reported as a warning.

MOVE TO THE NEWER VERSION (PM, Admin). On the Setup tab, when the template designer releases a newer version: content moves by section. A section that is unchanged keeps its content and confirmations; a new section starts empty (the project's readiness or each task's Submit waits for it); a removed section is kept read-only in the history. Approved records and earlier exports never change: each approved task goes back for approval on the new version, or back to its author when the new version needs more from it. The Setup tab shows which, for each task, before you move. The move waits while tasks are in review.

EDGE-CASE REQUESTS (PM, Admin). On the Benchmark tab: the cases the project's SMEs asked Studio for, each with Studio's answer. One that didn't reach Studio (Studio was down or not connected) can be sent again; every attempt is kept.

NEW DATASET VERSION FROM STUDIO. When Studio publishes a dataset version (for instance with a case an SME asked for), it is listed on the Setup tab under Environment and data. Binding it is the PM's choice: save the new binding and confirm it.`;
