import { StrictMode, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import characterSrc from '../assets/skills-character.webp';
import { theme, THEME_NAMES, typefaces } from '../theme/tokens';
import {
  Button, Chart, ChoiceRadio, DatePicker, DocumentLibrary, ErrorSummary, FileUpload, FloatingHelp, Form, FormGroup, HeadlineTile, JudgementControl,
  KeyFindings, LongTextBox, Message, MultiChoice, NumberBox, PageFrame, PickFromList, PickList, Progress, ReadinessCard, RecordView, Refusal,
  RequestForm, SaveSubmit, ScreenRenderer, SearchablePickList, SkillsScreen, StatusPill, Table, TableWithRowForm, Tabs, TextBox, TileRow, TimeField,
  CATALOGUE, KINDS, useFieldInFocus, useTracked, YesNo, type ChartSpec, type ChosenFile, type Entered, type Judgement, type RequestState, type Row,
} from '../src';
import { CHARTS, CHOICES_14, CHOICES_3, CHOICES_4, CHOICES_7, DEFINITION, DOCUMENTS, EXISTING, FIELDS, menuFor, NOTIFICATIONS, PRODUCTS, ROWS, SKILLS, type ProductKey } from './content';
import { CHART_SAMPLES } from './chart-samples';
import './sample.css';

const ZONE = 'Asia/Kolkata';
const SECTIONS = ['Theme', 'Controls', 'Capturing', 'Showing', 'Charts', 'Chart kinds', 'Guiding', 'A drawn screen', 'Skills'] as const;
type Section = (typeof SECTIONS)[number];

const query = new URLSearchParams(window.location.search);
const read = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => (allowed.includes(query.get(key) as T) ? (query.get(key) as T) : fallback);

function Block({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3 border-t border-line pt-4">
      <h2 className="font-display text-xl font-semibold text-ink">{title}</h2>
      {note ? <p className="font-sans text-sm text-muted">{note}</p> : null}
      {children}
    </section>
  );
}

const SWATCH: Record<string, string> = {
  page: 'bg-page', panel: 'bg-panel', ink: 'bg-ink', muted: 'bg-muted', line: 'bg-line', action: 'bg-action', good: 'bg-good', attention: 'bg-attention',
  problem: 'bg-problem', neutral: 'bg-neutral', proposed: 'bg-proposed', 'series-1': 'bg-series-1', 'series-2': 'bg-series-2', 'series-3': 'bg-series-3',
  'series-4': 'bg-series-4', 'series-5': 'bg-series-5', 'series-6': 'bg-series-6', 'series-7': 'bg-series-7', 'series-8': 'bg-series-8', skills: 'bg-skills',
};

function ThemeSection({ dark }: { dark: boolean }) {
  const values = dark ? theme.dark : theme.light;
  return (
    <>
      <Message kind="information" title="These values were approved by the owner on 12 Dec 2026">They are read from Authoring's theme. A change to any value needs his word, and is made in one file.</Message>
      <Block title="The named colours" note={dark ? 'Dark values.' : 'Light values.'}>
        <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-4 lg:grid-cols-5">
          {THEME_NAMES.map((name) => (
            <li key={name} className="flex flex-col gap-1 rounded-lg border border-line bg-panel p-2">
              <span className={`h-10 w-full rounded-md border border-line ${SWATCH[name]}`} />
              <span className="font-sans text-sm font-semibold capitalize text-ink">{name.replace('-', ' ')}</span>
              <span className="font-mono text-xs text-muted">{values[name]}</span>
            </li>
          ))}
        </ul>
      </Block>
      <Block title="The three typefaces">
        <p className="font-sans text-base text-ink">{typefaces.text}, for text. The quick brown fox jumps over the lazy dog.</p>
        <p className="font-display text-2xl font-semibold text-ink">{typefaces.display}, for headings and the main button</p>
        <p className="font-mono text-base tabular-nums text-ink">{typefaces.numbers}, for numbers: 0123456789</p>
      </Block>
      <Block title="Buttons" note="One main (filled) button on a page; every other button is plain.">
        <div className="flex flex-wrap items-center gap-3"><Button look="main">Save</Button><Button>Cancel</Button><Button disabled>Submit</Button><Button look="quiet">Clear</Button></div>
      </Block>
    </>
  );
}

function ControlsSection() {
  const [v, setV] = useState({ text: 'Example title', long: 'Several lines can be typed here. The box grows with the text.', number: '1200', radio: '', multi: ['option-2'], yes: false, pick: '', one: [] as string[], many: ['option-3', 'option-9'], date: '2026-12-12', time: '14:02', proposed: 'A value the AI filled in' });
  const [accepted, setAccepted] = useState(false);
  const [file, setFile] = useState<ChosenFile | null>(null);
  const set = <K extends keyof typeof v>(k: K) => (value: (typeof v)[K]) => setV((s) => ({ ...s, [k]: value }));
  return (
    <>
      <Block title="Every control" note="Label above, help under it, the error beside it. All the same height. Try each with the keyboard only.">
        <Form title="The eleven controls" help="Each kind of field always gets the same control." state="unsaved">
          <TextBox id="c-text" label="Text box" help="One line of text. The limit is shown." required limit={80} example="Example title" value={v.text} onChange={set('text')} />
          <LongTextBox id="c-long" label="Long text box" help="Grows with the text, then scrolls." limit={400} value={v.long} onChange={set('long')} />
          <NumberBox id="c-number" label="Number box" help="Letters are refused. The unit sits beside it." unit="units" min={1} max={5000} value={v.number} onChange={set('number')} />
          <ChoiceRadio id="c-radio" label="Choice (radio)" help="One of up to 5. Nothing is chosen until you choose." required choices={CHOICES_4} value={v.radio} onChange={set('radio')} />
          <MultiChoice id="c-multi" label="Multi-choice (checkboxes)" help="Several of up to 10. Select all appears above 5 choices." choices={CHOICES_7} value={v.multi} onChange={set('multi')} />
          <YesNo id="c-yes" label="I have read the reference material" help="Yes or no: a statement that is true when ticked." value={v.yes} onChange={set('yes')} />
          <PickList id="c-pick" label="Pick list" help="One of 6 to 10." choices={CHOICES_7} value={v.pick} onChange={set('pick')} />
          <SearchablePickList id="c-one" label="Searchable pick list" help="One of more than 10. Type to search." choices={CHOICES_14} value={v.one} onChange={set('one')} />
          <SearchablePickList id="c-many" several label="Searchable pick list, several" help="What is chosen is shown as chips you can remove. Select all appears above 5 choices." choices={CHOICES_14} value={v.many} onChange={set('many')} />
          <DatePicker id="c-date" label="Date picker" help="Type a date or open the calendar." earliest="2026-01-01" latest="2027-12-31" value={v.date} onChange={set('date')} />
          <TimeField id="c-time" label="Time" help="Always shown with its time zone." zone={ZONE} value={v.time} onChange={set('time')} />
          <FileUpload id="c-file" label="File upload" help="One document." kinds={[{ name: 'Word', endings: ['.docx'] }, { name: 'PDF', endings: ['.pdf'] }]} maxBytes={20 * 1024 * 1024} value={file} onChoose={(f) => setFile({ name: f.name, bytes: f.size })} onRemove={() => setFile(null)} />
        </Form>
      </Block>
      <Block title="The states every control has">
        <Form title="States" state="errors" errorCount={1}>
          <TextBox id="s-error" label="With an error" required error="Enter a title of at least three words." value="Hi" onChange={() => undefined} />
          <TextBox id="s-off" label="Cannot be used" offReason="Off until the task is assigned to you." value="" onChange={() => undefined} />
          <TextBox id="s-read" label="Read only" readOnly value="Shown as text, not as a greyed box" onChange={() => undefined} />
          <TextBox id="s-proposed" label="Filled in by AI" help="It carries the Proposed mark until you accept it." proposed={!accepted} onAccept={() => setAccepted(true)} value={v.proposed} onChange={set('proposed')} />
          <NumberBox id="s-short" label="A short control for a short value" width="short" unit="%" value="45" onChange={() => undefined} />
        </Form>
      </Block>
    </>
  );
}

function CapturingSection() {
  const [editing, setEditing] = useState<Row | 'new' | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [picked, setPicked] = useState('');
  const [judgements, setJudgements] = useState<Record<string, Judgement>>({ a: { choice: '', reason: '' }, b: { choice: 'correct', reason: '' } });
  const [changed, setChanged] = useState('Check the item against the list');
  const [request, setRequest] = useState<RequestState>('draft');
  const [howMany, setHowMany] = useState('12');
  const tracked = useTracked();
  const check = async () => {
    setRequest('checking');
    const done = await tracked.run({ words: 'Checking your request', aboutSeconds: 3, call: (signal) => new Promise<string>((resolve, reject) => { const t = setTimeout(() => resolve('ok'), 2500); signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('cancelled')); }); }), produced: () => 'The preview is ready.' });
    setRequest(done.ok ? 'ready' : 'draft');
  };
  return (
    <>
      <Block title="5.1 Form" note="One column, labels above, never side-by-side fields. Headings group the fields.">
        <Form title="Example form" help="A fixed set of single values." state="saved" savedAt="14:02" savedBy="Example Admin">
          <TextBox id="f-name" label="Name" required value="Example name" onChange={() => undefined} />
          <FormGroup heading="A group of fields" help="A record with parts is shown the same way.">
            <TextBox id="f-role" label="Role" value="Example role" onChange={() => undefined} />
            <NumberBox id="f-hours" label="Hours each week" unit="hours" value="10" onChange={() => undefined} />
          </FormGroup>
        </Form>
      </Block>
      <Block title="5.2 Table" note="34 rows: search, a filter, sorting, a count and paging with 10, 25 or 50 rows. On a phone each row is a card.">
        <Table title="Example items" columns={[{ id: 'name', label: 'Item', searchable: true, sortable: true }, { id: 'group', label: 'Group', searchable: true, sortable: true }, { id: 'count', label: 'Count', sortable: true, number: true }, { id: 'state', label: 'State' }]} rows={ROWS} filters={[{ columnId: 'group', label: 'Group', options: ['Group A', 'Group B', 'Group C'] }]} mainAction={{ label: 'Add an item', onAction: () => undefined }} rowActions={[{ label: 'Open', onAction: () => undefined }]} emptyText="No items yet." draw={(row, c) => (c.id === 'state' ? <StatusPill look={row.values.state === 'Complete' ? 'good' : 'attention'}>{String(row.values.state)}</StatusPill> : undefined)} />
        <Table title="Empty list" columns={[{ id: 'name', label: 'Item', searchable: true }]} rows={[]} mainAction={{ label: 'Add the first item', onAction: () => undefined }} emptyText="No items yet. Items you add are listed here." />
        <Table title="Loading list" columns={[{ id: 'name', label: 'Item', searchable: true }]} rows={[]} state="loading" emptyText="" />
        <Table title="List with an error" columns={[{ id: 'name', label: 'Item', searchable: true }]} rows={[]} state="error" errorText="The list did not arrive. Check the connection and open the page again." emptyText="" />
      </Block>
      <Block title="5.3 Table with row form" note="Add and Edit open the form in a side panel. On a phone the panel is a full screen with Back.">
        <TableWithRowForm title="Example steps" columns={[{ id: 'name', label: 'Step', searchable: true, sortable: true }, { id: 'group', label: 'Group' }]} rows={ROWS.slice(0, 4)} emptyText="No steps yet." addLabel="Add a step" editing={editing} onAdd={() => setEditing('new')} onEdit={setEditing} onClose={() => setEditing(null)} rowForm={(row) => (
          <div className="flex flex-col gap-4">
            <TextBox id="rf-name" label="Step" required help="One action, starting with a verb." value={row ? String(row.values.name) : ''} onChange={() => undefined} />
            <ChoiceRadio id="rf-group" label="Group" choices={[{ value: 'Group A', label: 'Group A' }, { value: 'Group B', label: 'Group B' }, { value: 'Group C', label: 'Group C' }]} value={row ? String(row.values.group) : ''} onChange={() => undefined} />
            <div className="flex justify-end gap-3"><Button onClick={() => setEditing(null)}>Cancel</Button><Button onClick={() => setEditing(null)}>Keep</Button></div>
          </div>
        )} />
      </Block>
      <Block title="5.4 Document library" note="Upload, version, status, who and when, and Approve where the flow has one.">
        <DocumentLibrary title="Example documents" documents={DOCUMENTS} emptyText="No documents yet." onUploadOpen={() => setUploadOpen(true)} onUploadClose={() => setUploadOpen(false)} onApprove={() => undefined} uploadForm={uploadOpen ? <FileUpload id="dl-file" label="Document" required kinds={[{ name: 'Word', endings: ['.docx'] }, { name: 'PDF', endings: ['.pdf'] }]} maxBytes={20 * 1024 * 1024} value={null} onChoose={() => setUploadOpen(false)} onRemove={() => undefined} /> : undefined} />
      </Block>
      <Block title="5.5 Pick from a list" note="For something that already exists: a searchable list showing name and version. Never free text.">
        <Form title="Pick something that exists" state="untouched">
          <PickFromList id="pf" label="Based on" help="Type to search by name." required items={EXISTING} value={picked} onChange={setPicked} />
        </Form>
      </Block>
      <Block title="5.6 Request form with preview" note="Ask, check, see what will be made and what is refused, then confirm.">
        <RequestForm title="Ask for more examples" state={request} progress={tracked.progress} onCancelCheck={tracked.cancel} onCheck={() => void check()} onConfirm={() => setRequest('done')} doneText="10 examples were made." preview={{ willMake: ['10 examples of the first kind'], refused: [{ what: '2 examples of the second kind', why: 'nothing in the list covers that kind. An Admin can add it.' }] }} form={
          <Form title="The request" state="unsaved"><NumberBox id="rq-n" label="How many" required unit="examples" min={1} max={100} value={howMany} onChange={setHowMany} /></Form>
        } />
      </Block>
      <Block title="5.7 Judgement control" note="Correct, Change or Exclude. Never a default. Change opens the field; Exclude asks for a reason.">
        <JudgementControl id="a" what="Step 2" proposed value={<p>Check the item against the list</p>} source="Page 3 of the uploaded document, step B" judgement={judgements.a!} onJudge={(j) => setJudgements((s) => ({ ...s, a: j }))} changeField={<TextBox id="j-change" label="Step 2" value={changed} onChange={setChanged} />} />
        <JudgementControl id="b" what="Step 1" value={<p>Confirm the item is the one named</p>} source="Page 3 of the uploaded document, step A" judgement={judgements.b!} onJudge={(j) => setJudgements((s) => ({ ...s, b: j }))} judgedBy="Example SME" judgedAt="12 Dec 2026" />
      </Block>
    </>
  );
}

function ShowingSection() {
  return (
    <>
      <Block title="5.8 Record view" note="One item, read-only. Two columns on a desktop, one on a phone.">
        <RecordView title="Example item 4" sections={[{ heading: 'About', items: [{ label: 'Name', value: 'Example item 4' }, { label: 'Group', value: 'Group B' }, { label: 'Added', value: '12 Dec 2026 by Example Admin' }, { label: 'State', value: <StatusPill look="good">Complete</StatusPill> }] }, { heading: 'Details', items: [{ label: 'Amount', value: '1,200 units' }, { label: 'Opens at', value: `09:30 ${ZONE}` }] }]} />
      </Block>
      <Block title="5.9 Readiness card">
        <ReadinessCard title="Readiness" lines={[{ id: 'r1', label: 'Basics', done: true, href: '#' }, { id: 'r2', label: 'Choices', done: true, href: '#' }, { id: 'r3', label: 'Steps', done: false, stateWords: '2 errors', look: 'problem', href: '#' }, { id: 'r4', label: 'Papers', done: false, href: '#' }]} />
      </Block>
      <Block title="5.10 Status pill" note="Five looks only, always with words.">
        <div className="flex flex-wrap gap-3"><StatusPill look="good">Complete</StatusPill><StatusPill look="attention">Needs approval</StatusPill><StatusPill look="problem">Refused</StatusPill><StatusPill look="neutral">Not sent</StatusPill><StatusPill look="proposed">Proposed</StatusPill></div>
      </Block>
      <Block title="5.11 Headline figure tile" note="A row of at most four.">
        <TileRow tiles={[{ label: 'Example A', figure: '79%', outOf: '19 of 24 finished', pills: [{ look: 'good', words: 'No failures' }] }, { label: 'Example B', figure: '71%', outOf: '17 of 24 finished', pills: [{ look: 'problem', words: '2 failures' }, { look: 'neutral', words: '3 attempts' }] }, { label: 'Example C', figure: '63%', outOf: '15 of 24 finished' }, { label: 'Items in the set', figure: '24', outOf: 'the same for everyone' }]} />
        <div className="max-w-xs"><HeadlineTile label="One tile on its own" figure="143" outOf="items in all" /></div>
      </Block>
      <Block title="5.12 Key findings card" note="Up to six plain sentences, each opening its evidence.">
        <KeyFindings writtenByModel={{ storedAt: `12 Dec 2026, 14:02 ${ZONE}` }} findings={[{ id: 'finding-1', sentence: 'Example A finished 19 of 24 items, the most of the three.', evidenceHref: '#' }, { id: 'finding-2', sentence: 'All three were weakest on part four.', evidenceHref: '#' }, { id: 'finding-3', sentence: 'Example C took the least time for each item.', evidenceHref: '#' }]} />
      </Block>
    </>
  );
}

function SampleHelp({ section }: { section: string }) {
  const at = useFieldInFocus();
  return (
    <FloatingHelp context={{ screen: 'Sample page', tab: section, ...at }} onAsk={async (q) => `This is a made-up answer for the sample page. You asked: "${q}".`}>
      <p><span className="font-semibold">What to enter: </span>one action, starting with a verb.</p>
      <p><span className="font-semibold">What not to enter: </span>the answer for a particular case, or anyone's personal details.</p>
    </FloatingHelp>
  );
}

function GuidingSection({ help }: { help: boolean }) {
  const [tab, setTab] = useState('two');
  const slow = useTracked();
  const failing = useTracked();
  const wait = (ms: number, fail: boolean) => (signal: AbortSignal) => new Promise<number>((resolve, reject) => { const t = setTimeout(() => (fail ? reject(new Error('The document could not be read: it is protected by a password. Upload a copy without one.')) : resolve(5)), ms); signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('cancelled')); }); });
  return (
    <>
      <Block title="5.14 Tabs" note="Each tab is marked complete, has errors or untouched. The strip above jumps to the first tab with something missing. Use the arrow keys.">
        <Tabs label="Example tabs" current={tab} onSelect={setTab} line={`What to do on this tab: this is tab "${tab}".`} tabs={[{ id: 'one', label: 'First', mark: 'complete', group: 'Group one' }, { id: 'two', label: 'Second', mark: 'errors', errorCount: 2, group: 'Group one' }, { id: 'three', label: 'Third', mark: 'untouched', group: 'Group two' }, { id: 'four', label: 'Fourth', mark: 'read_only', group: 'Group two' }]}>
          <Form title="What this tab holds" state="untouched"><TextBox id="g-field" label="Example field" help="Click in here, then open the help: it knows where you are." value="" onChange={() => undefined} /></Form>
        </Tabs>
      </Block>
      <Block title="Save and Submit" note="At the top and again at the bottom of every dynamic screen. Submit is always shown; when off, it is greyed with the reason. On a phone the bottom bar is fixed to the bottom of the screen.">
        <SaveSubmit place="top" state="unsaved" onSave={() => undefined} onSubmit={() => undefined} submitOffReason="2 errors on Second" />
        <SaveSubmit place="top" state="saved" savedAt="14:02" onSave={() => undefined} onSubmit={() => undefined} submitWillDo="Submitting sends this for approval. You can still read it afterwards; you cannot edit it." />
        <SaveSubmit place="top" state="unsaved" notReached onSave={() => undefined} onSubmit={() => undefined} submitOffReason="it is not saved yet" />
      </Block>
      <Block title="5.15 Progress indicator" note="Always for an AI call. It says what is happening, lets you cancel, and ends by saying what it produced or why it failed.">
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => void slow.run({ words: 'Reading your document', aboutSeconds: 4, call: wait(4000, false), produced: (n) => `${n} values were proposed.` })}>Start a slow call</Button>
          <Button onClick={() => void failing.run({ words: 'Reading your document', aboutSeconds: 2, call: wait(1500, true), produced: () => '' })}>Start a call that fails</Button>
        </div>
        <Progress progress={slow.progress} onCancel={slow.cancel} />
        <Progress progress={failing.progress} onCancel={failing.cancel} />
        <Progress progress={{ state: 'running', words: 'Reading your document', secondsLeft: 20 }} onCancel={() => undefined} />
        <Progress progress={{ state: 'done', produced: '5 values were proposed.' }} />
        <Progress progress={{ state: 'failed', why: 'The document could not be read: it is protected by a password. Upload a copy without one.' }} />
      </Block>
      <Block title="5.16 Message" note="Error, warning, information. Errors are listed together at the top, each linking to its field.">
        <ErrorSummary errors={[{ fieldId: 'g-field', where: 'Example field', text: 'enter a value' }, { fieldId: 'g-field', where: 'Second example', text: 'choose one of the options' }].map((e, i) => ({ ...e, fieldId: i === 0 ? e.fieldId : 'c-radio' }))} />
        <Message kind="warning" title="This project's setup has changed since you opened it">Open the page again to see the latest.</Message>
        <Message kind="information" title="Nothing is saved to your draft until you apply" />
        <Refusal what="The export was refused" rule="Setup must be confirmed for the current template version before export." whoCanFix="The project's Admin or PM, on the Setup page." />
      </Block>
      <Block title="5.17 Floating help" note={help ? 'The purple helper sits in the bottom right corner of every screen, above the Save bar. Click in a field, then open it: it knows where you are. It opens as a card on a desktop and as a sheet on a phone.' : 'The floating help is the SME app\'s. Choose "SME app" above to see it, on every screen.'}>
        <p className="font-sans text-sm text-muted">It explains. It never fills, saves, submits or judges.</p>
      </Block>
    </>
  );
}

function DrawnSection() {
  const [entered, setEntered] = useState<Entered>({ title: 'Example title', level: 'option-2', steps: [{ step: 'Confirm the item is the one named', needs: '', reviewed: false }], amount: '120' });
  const [state, setState] = useState<'unsaved' | 'saved'>('unsaved');
  const [proposed, setProposed] = useState(['summary']);
  const [submitted, setSubmitted] = useState(false);
  const withProposal = { summary: 'A short summary the AI proposed from a document.', ...entered };
  const errors: Record<string, string> = String(entered.title ?? '').trim().split(/\s+/).length < 2 ? { title: 'Enter at least two words.' } : {};
  return (
    <Block title="A screen drawn by the one renderer" note="Drawn from a made-up screen definition and a list of fields with their kinds: one field of every kind. Nothing on this screen was laid out by hand.">
      {submitted ? <Message kind="information" title="Submitted. On the sample page nothing is sent anywhere." /> : null}
      <ScreenRenderer definition={DEFINITION} fields={FIELDS} entered={withProposal} onEnter={(id, value) => { setEntered((e) => ({ ...e, [id]: value })); setState('unsaved'); }} errors={errors} proposed={proposed} onAccept={(id) => { setProposed((p) => p.filter((x) => x !== id)); setEntered((e) => ({ ...e, [id]: withProposal[id as 'summary'] })); }} zone={ZONE} existing={{ based_on: EXISTING }} documents={{ papers: DOCUMENTS.slice(0, 3) }} state={state} savedAt="14:02" onSave={() => setState('saved')} onSubmit={() => setSubmitted(true)} submitWillDo="Submitting sends this for approval. You cannot edit it afterwards." />
    </Block>
  );
}

function Sample() {
  const [product, setProduct] = useState<ProductKey>(read('product', ['studio', 'authoring', 'rlgym', 'sme'] as const, 'authoring'));
  const [dark, setDark] = useState(read('theme', ['light', 'dark'] as const, 'light') === 'dark');
  const [section, setSection] = useState<Section>(read('section', SECTIONS, 'Theme'));
  const [phone, setPhone] = useState(false);
  const [runsIn, setRunsIn] = useState<'local' | 'gcp'>('local');
  const embedded = query.get('embed') === '1';
  const p = PRODUCTS[product];
  const shown: Section = section === 'Skills' && !p.skills ? 'Theme' : section;
  const pick = 'min-h-11 rounded-md border border-control bg-field px-2 font-sans text-sm text-ink sm:min-h-9';

  const toolbar = (
    <div data-sample-toolbar className="flex flex-wrap items-center gap-3 border-b border-line bg-panel px-4 py-2 font-sans text-sm text-ink">
      <span className="font-semibold">Sample page</span>
      <label className="flex items-center gap-2">Frame as<select className={pick} value={product} onChange={(e) => setProduct(e.target.value as ProductKey)}>{(Object.keys(PRODUCTS) as ProductKey[]).map((k) => <option key={k} value={k}>{PRODUCTS[k].name}</option>)}</select></label>
      <label className="flex items-center gap-2">Show<select className={pick} value={shown} onChange={(e) => setSection(e.target.value as Section)}>{SECTIONS.filter((s) => s !== 'Skills' || p.skills).map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
      <Button onClick={() => setDark((d) => !d)}>{dark ? 'Switch to light' : 'Switch to dark'}</Button>
      {!embedded ? <Button onClick={() => setPhone((x) => !x)}>{phone ? 'Back to desktop width' : 'Show at phone width (360)'}</Button> : null}
      {shown === 'Skills' ? <label className="flex min-w-0 flex-wrap items-center gap-2">Pretend the product runs<select className={`${pick} max-w-full`} value={runsIn} onChange={(e) => setRunsIn(e.target.value as 'local' | 'gcp')}><option value="local">locally (as now)</option><option value="gcp">in GCP (not built; shows the screen only)</option></select></label> : null}
    </div>
  );

  if (phone && !embedded) {
    const src = `?embed=1&product=${product}&theme=${dark ? 'dark' : 'light'}&section=${encodeURIComponent(shown)}`;
    return (
      <div className={dark ? 'dark' : ''}>
        <div className="flex min-h-screen flex-col bg-page">
          {toolbar}
          <div className="flex flex-col items-center gap-2 p-4">
            <p className="font-sans text-sm text-muted">The same page in a frame 360 wide, as a phone's browser shows it. Use the choices inside the frame.</p>
            <iframe title="The sample page at phone width" src={src} className="h-200 w-90 rounded-xl border border-control bg-page" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={dark ? 'dark' : ''}>
      {toolbar}
      <PageFrame
        product={{ name: p.name, homeHref: '#' }}
        who={{ workspace: 'example-workspace', person: 'Example Person', role: p.role }}
        menu={menuFor(product)}
        notifications={NOTIFICATIONS}
        skills={p.skills ? { href: '#skills', current: shown === 'Skills', onOpen: () => setSection('Skills') } : undefined}
        signOut={{ onSignOut: () => undefined }}
        head={shown === 'Skills'
          ? { back: { label: 'Back', href: '#' }, title: 'Skills', help: 'Choose a skill and say what you need.' }
          : { back: { label: 'Example parent page', href: '#' }, title: `Common screen parts · ${shown}`, pill: <StatusPill look="attention">Needs approval</StatusPill>, help: 'Every widget and control, in the one theme. Names and values are made up.', actions: shown === 'A drawn screen' ? undefined : <Button>Example action</Button> }}
      >
        {shown === 'Theme' ? <ThemeSection dark={dark} /> : null}
        {shown === 'Controls' ? <ControlsSection /> : null}
        {shown === 'Capturing' ? <CapturingSection /> : null}
        {shown === 'Showing' ? <ShowingSection /> : null}
        {shown === 'Charts' ? <Block title="5.13 Chart" note="The first five kinds. Each has a title, one scale, a legend when there is more than one series, and its table. The kinds added from the catalogue are under Chart kinds.">{CHARTS.map((c, i) => <Chart key={c.title} spec={c} table={i === 4 ? 'one_click' : 'below'} caption={i === 4 ? 'The table is one click away on this one.' : undefined} />)}</Block> : null}
        {shown === 'Chart kinds' ? (
          <Block title="The chart kinds of the catalogue" note={`${CATALOGUE.filter((c) => c.kinds.length > 0).length} of the catalogue's 60 kinds are drawn by the Chart widget. Each shows what data it needs. The first five are under "Charts".`}>
            {(Object.keys(KINDS) as Array<keyof typeof KINDS>).map((id) => (
              <div key={id} className="flex min-w-0 flex-col gap-1">
                <p className="font-sans text-sm text-muted"><span className="font-semibold text-ink">{KINDS[id].name}</span> · {KINDS[id].needs}</p>
                <Chart spec={CHART_SAMPLES[id] as ChartSpec} table="one_click" />
              </div>
            ))}
          </Block>
        ) : null}
        {shown === 'Guiding' ? <GuidingSection help={p.help} /> : null}
        {shown === 'A drawn screen' ? <DrawnSection /> : null}
        {p.help ? <SampleHelp section={shown} /> : null}
        {shown === 'Skills' && p.skills ? <SkillsScreen skills={SKILLS} runsIn={runsIn} characterSrc={characterSrc} onStart={() => undefined} /> : null}
      </PageFrame>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Sample /></StrictMode>);
