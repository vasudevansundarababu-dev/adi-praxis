/**
 * Plain-words help for the project's Policy page (policy-library projects, e.g. KYC Judgment; D-089–D-092 and the fact
 * list, 26 Nov 2026). One source for the Support Bot's help pack and the page's own "How this page works" section.
 * Each paragraph starts with its heading (before the first full stop), which the offline bot matches on; paragraphs are
 * separated by blank lines. Keep it in step with the page when it changes.
 */
export const POLICY_PAGE_HELP = `POLICY PAGE (PM, Admin). For a policy-library project (for example KYC Judgment), the project's Policy page (headed "Policy rules") builds the policy library the benchmark uses. For these projects the Policies tab on the project page opens it; other projects keep their rules on the Policies tab itself. It opens with a setup checklist of five steps: Documents, Facts, AI suggestions, Review and Export. The step to do next is highlighted. Each step's button takes you to the part of the page where you do it.

POLICY CHECKLIST STEP 1, DOCUMENTS. Upload each policy document (official texts such as a federal or state rule, and the bank's own policies) and set its details: kind (official text or bank policy), ISO jurisdiction (US, or a state such as US-CA), and for an official text where and when it was downloaded. Also set the date it is in force from. A document is "Ready" when all of these are set. Rules are extracted from the documents as drafts.

POLICY CHECKLIST STEP 2, FACTS. Load the fact catalog: the list of facts the environment knows about each case. "See the fact list" shows every fact with its variable, description, type and allowed values, where it comes from, and how many rules use it. Click a rule count to see those rules in the review queue. The list is read-only.

WHAT IS A FACT. A fact is one thing known about a case, which a rule's condition can test. Each fact has a variable name (the id conditions use), a type (yes/no, a choice from a list, a number, a date or text) and where it comes from. Most facts are case data: a field of each case, such as the product or the customer's citizenship. A derived fact is not in the case data; a rule of the library defines it from other facts. Example: us_person (is this party a US person?) is not in the case data. A rule of the library, such as R-US-PERSON-DEFINITION, defines it from case facts like citizenship, and once that rule is approved other rules can use us_person in their conditions. Until then the page warns that no approved rule defines "US person".

WHAT IS A VARIABLE. The variable is the fact's id exactly as conditions write it, in lower case with underscores, for example product, citizenship or us_person. The fact list shows it in monospace.

WHAT IS A CONDITION ("WHEN IT APPLIES"). A rule's condition says which cases the rule applies to, written over facts. Example: product == teen_joint means the rule applies only to teen joint accounts. Conditions can combine tests: all of them, any of them, or not. A rule that applies to every case can say so: its condition then reads "Applies wherever the project's approved scope applies". A rule cannot be approved until its condition is set. Every fact a condition names must be in the fact catalog or be defined by a rule.

POLICY CHECKLIST STEP 3, AI SUGGESTIONS. "Suggest library details (AI)" asks the AI to fill in each draft's library details and condition from its source text, for all drafts or for one document's. Admins see a cost estimate first. The AI only fills drafts nobody has edited, and only with values that pass the checks. Where a person has already edited a draft, its suggestion is offered on the rule page instead of written in. If no worker is running, the page says so and the request waits. An AI suggestion is never an approval: every rule still needs a person to check it against its source and confirm it.

POLICY CHECKLIST STEP 4, REVIEW. The review queue lists every draft rule with its document, jurisdiction, status and next action, 10 rows a page. Filter by document, next action, jurisdiction, status or a fact, or search by rule key or title. Click a next action to open the rule at the field to fix. In a policy-library project the review queue is the only place to approve rules.

LIBRARY DETAILS. Each rule needs five library details. Kind: regulation, policy or business rule. Issuer: federal, state or bank. Jurisdiction: an ISO code such as US or US-CA (the rule's own, else its document's). Subject: whether the rule is about the case or about one party. Scope: the business process it belongs to, such as account opening, and optionally the customer types, product lines and channels it covers.

IN FORCE FROM, AND INHERITANCE. Every rule needs the date it is in force from. Set it once on the document and every rule from that document inherits it. A rule's own date, set on its page, wins over the document's. The rule's date comes from the document its requirement quote cites.

NEXT ACTION "SET WHEN IT APPLIES". The rule has no condition yet. Open it and set the condition: the facts and values of the cases it applies to (for example product == teen_joint), or say it applies to every case in the project's scope. The AI suggestions step can propose one for you to check.

NEXT ACTION "FILL IN LIBRARY DETAILS". One or more of kind, issuer, jurisdiction, subject or scope is missing, or the jurisdiction is not a real ISO code. Open the rule and fill them in.

NEXT ACTION "SET THE IN-FORCE DATE". Neither the rule nor its document has an in-force date. Set the date on the document (in the Documents step) so all its rules inherit it, or on the rule itself.

NEXT ACTION "LINK TO A SOURCE QUOTE" AND "CHECK THE QUOTE". Every rule must be backed by an exact quote from its document. Link one, or check a quote that no longer matches the document text exactly, and fix it.

NEXT ACTION "ANSWER THE OPEN QUESTION". The AI suggestions left a question about the rule that matters for the library, for example whether it duplicates another rule or which customers it covers. Read it on the rule page, then fix the rule (its condition or library details), or exclude it if it is a duplicate. Older annotation questions are kept but no longer hold a rule back in a policy-library project.

THE RULE PAGE. Open a rule from the review queue to see only what the policy library and the benchmark run use. From the top: its status and the one next action; the requirement beside the source quote that backs it, with a tick when the quote is found word for word in the document; when it applies (the condition in plain words) and the facts it uses; the library details; the date it is in force from (its own, or its document's); a fact it defines, if any; any exceptions; and its version history. "Edit the text, the in-force date and the quotes" is at the bottom. Why it matters: you check the rule against its source before you confirm it. Example: R-ELSEWHERE-TEEN-JOINT-ACCOUNT-AGE shows the rule that a teen joint account is for a minor aged 16 or younger, the bank policy sentence it comes from, and when it applies: the product is a teen joint account and the party is the minor.

"TO FIX" ON THE RULE PAGE. At the top of a draft rule, "To fix" lists every problem left on the rule, each as a link. Click one to go straight to its field: the page opens the section it is in, scrolls to it and puts the cursor in it. The field has an amber outline and a hint under it that says what is missing and how to fix it. The hint goes away as soon as you fill the field in; save to clear the problem. Example: "Jurisdiction is missing" takes you to the Jurisdiction box, with the hint "Enter US for federal or bank rules, or US-CA for California." An open question from the AI shows beside the field it is about; you answer it by changing that field and saving.

"NEXT PROBLEM" ON THE RULE PAGE. The bar at the bottom of a draft rule has a "Next problem" button that takes you to the next item in "To fix", top to bottom, so you never scroll to look for it. When nothing is left the bar reads "Ready to approve", with a link to approve the rule in the review queue. Example: a rule missing its issuer and its in-force date takes two presses: Issuer first, then the in-force date.

ANSWERING AN OPEN QUESTION. Under each open question in the Status block there is an answer box. Type your answer in your own words and press "Save answer". It is saved exactly as you typed it, with your name and the time, and the question shows as answered. Saving an answer changes no field: change the field yourself, or use "Fill from my answer". Example: to "Should the rule cover remote openings?" you answer "Mobile licences are fine for both branch and remote."

"FILL FROM MY ANSWER" (AI). Press it instead of "Save answer" and the AI reads your answer, the question, the rule and the fact list, and proposes field changes. Each shows before → after with Accept, Reject and "Show field"; "Accept all" takes them all. Nothing changes until you accept, and accepting saves a new draft, so the usual checks still apply: a condition still needs its source quote, and you still approve the rule in the review queue. When the AI cannot place part of your answer it says so, for example "I couldn't tell which channel you meant", and you fill that field by hand; it never uses a fact that is not in the fact list. Example: "Mobile licences are fine for both branch and remote" proposes Channels: not set → branch, remote. The AI has a daily budget; when it is used up the button reads "AI answers are paused for today (budget reached)" and the answer box still works.

"EXCLUDE SELECTED" IN THE REVIEW QUEUE. To take many rules out of the library at once, tick them in the review queue (or "Select all on this page", or "Select all N matching the filters" after a search or a Next action filter), press "Exclude selected", give one reason and confirm. Each rule is excluded exactly as from its own page, with your reason recorded on each; approved rules are never excluded. Example: search "SAR", select all matching, reason "AML, not account opening", and the message reads "Excluded 6 rules. Bring any back from its rule page." To select a list you already have, open "Paste rule keys", paste the keys one per line and press "Select these rules"; any key not in the queue is named.

EVERY QUOTE MUST BE FOUND WORD FOR WORD. A rule can only be approved when every one of its quotes is found in the document word for word, even if another quote already backs the same field. A quote that isn't found shows ⚠ and appears in "To fix" as "Quote 2 isn't in the document word for word", with a one-click "Remove this quote". Fix it by copying the exact words from the source, or remove it. Example: a stray quote "rules.14.requirement" next to a good one stops "Ready to confirm" until you remove it.

REVIEW RULES ONE AT A TIME. "Review rules one at a time" on the Policy page opens the simple screen: your rules on the left (Show: needs my decision, AI suggests exclude, approved or excluded; search; 10 a page), one rule in the middle and help on the right. "What the document says" shows the source words, coloured; "What the AI understood" shows the rule in plain lines (Applies to, Requires, Exceptions, Where), each coloured to match the words it comes from. Then press one of three buttons. Keys: A approve, C change, X exclude, N next; after each action the next rule opens.

WHAT DOES "CORRECT, APPROVE" DO? "✓ Correct, approve" approves the rule: you confirm the coloured lines match the document. It runs the same checks as the review queue, so it is greyed out, with what is missing listed under it, until every check passes; the AI never approves anything. Example: "Applies to: non-US citizens" matches the blue words "non-US citizen" in the source, so you press Correct, approve.

"CHANGE SOMETHING" AND "EXCLUDE" ON THE SIMPLE SCREEN. "✎ Change something": say what is wrong in your own words; your words are saved as typed, and "Fill from my answer" shows the change before → after for you to accept. Example: "It also applies to online applications, not only in branch." "✕ Exclude": choose why the rule doesn't belong (AML, not account opening; business customers only; duplicate of another rule; or type a reason). Example: "Report blocked property to OFAC within 10 days" is AML work after opening. You can bring any excluded rule back from its full rule page.

"AI SUGGESTS EXCLUDE". On "Review rules one at a time", Show: "AI suggests exclude" lists the rules the AI thinks don't belong in this library (retail individual account opening): AML work after opening, legal-entity customers, or a duplicate of another rule. Each shows its source sentence and the AI's one-line reason. Tick the ones you agree with and press "Exclude selected": each reason is filled in from the AI's (for example "AML, not account opening", or "Duplicate of R-HUMAN-FINAL-DECISION") and you can change it before you confirm. Press "Keep (it belongs)" when the AI is wrong: the rule goes back to your list and the AI won't suggest it again unless the rule changes. The AI only suggests; you choose, and both are recorded. The suggestions are grouped by reason (AML after the account is open, legal-entity customers, duplicates, task design or other), each with its count and a "Tick the n the AI is sure of" button. A suggestion marked "AI is unsure" is never ticked by that button: read it and choose. Example: the SAR rules ("File a SAR within 30 days") are in the AML group; press its tick button and exclude them in one go.

"WHAT THE AI UNDERSTOOD". On the one-rule screen the AI writes the rule in plain lines: Applies to, Requires, Exceptions and Where. Each line is coloured like the words in "What the document says" that back it; those words were checked against the document word for word, and a line with none says "not backed by the document yet". "Always applies" means the rule covers every application, so there is no "when". Example: "Requires: a permanent resident card, or a valid visa together with a foreign passport" in amber, matching the amber words in the source.

"TO FIX" ON THE ONE-RULE SCREEN. Above the three buttons, "To fix" lists what stops "Correct, approve", each with a one-click fix where possible: choose a missing library detail and Save, "Remove this quote" for a quote that isn't in the document word for word, "It always applies" when there is no "when", or enter the in-force date. Anything else has a link to the full rule page. Example: "Jurisdiction is missing" — type US and press Save; the item goes and approve becomes possible when nothing is left.

EXCLUDING A RULE. Exclude a draft rule that does not belong in the library, for example a duplicate of another rule or a rule about something outside this project. Open the rule (or press "Exclude…" in the review queue), give a reason and press Exclude. The rule leaves the review queue and the library, and the reason is recorded. Nothing is deleted: press "Bring back for review" on the rule page, with a reason, to make it a draft again. An approved rule is not excluded directly: edit it to make a new draft, then exclude that.

NEXT ACTION "COMPLETE THE RULE'S DEFINITION". The rule is missing part of its definition (what it requires, who or what it applies to, or its effect). Fill in the missing parts on its page.

NEXT ACTION "SAY HOW IT CHANGES THE VERSION BEFORE". The rule had an approved version before this draft. Say how the new version changes it (it contradicts, withdraws, tightens, narrows or clarifies it) with a short summary.

NEXT ACTION "APPROVE THE DEFINITION IT DEPENDS ON FIRST". The rule's condition uses a derived fact (such as us_person) whose defining rule is not approved yet. Approve the defining rule first; this rule then clears.

NEXT ACTION "CHECK STUDIO'S COVERAGE ANSWER". Studio checked whether the environment's cases cover this rule's condition ("Check coverage with Studio") and found gaps. Read the answer on the rule page and change the condition or accept it.

READY TO CONFIRM, AND "CONFIRM ALL READY". A rule with nothing left to do reads "Ready to confirm". "Confirm all ready" approves every ready rule within the current filter in one step. Your confirm is the approval. If any of those rules changed or gained a flag since the page loaded, nothing is confirmed and the page says why; reload and try again.

POLICY CHECKLIST STEP 5, EXPORT. "Export policy library (C1)" builds the policy library the benchmark serves: every approved rule with its versions, conditions, library details and derived facts, as one file with a revision number. If anything is missing, the export lists what to fix and nothing is exported. Each export is kept; download its exact file from the list.

WHY AI SUGGESTIONS ARE NOT APPROVAL. The AI can be wrong about what a rule says or when it applies. So it only drafts: it fills in suggestions for drafts nobody edited, and offers them for drafts a person has edited. A person checks each rule against its source quote and confirms it in the review queue. Only that confirm approves a rule, and only approved rules are exported.`;

/** The help as [heading, body] pairs, for the page's own help section. */
export function policyHelpSections(text = POLICY_PAGE_HELP): { heading: string; body: string }[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const i = p.indexOf('. ');
      return i < 0 ? { heading: p, body: '' } : { heading: p.slice(0, i), body: p.slice(i + 2) };
    });
}
