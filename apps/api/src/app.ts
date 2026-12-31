import { defaultProjectJdWriter, type ProjectJdWriter } from './projects/jd-proposal';
import { guardArchiveWrite } from './benchmark-v3/archive';
import { conversationRoutes } from './routes/conversation';
import { modelProviderRoutes } from './routes/model-providers';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import { forgeSettingsRoutes } from './routes/forge-settings';
import { forgeReviewRoutes } from './routes/forge-review';
import { forgeCandidateRoutes } from './routes/forge-candidate';
import { forgeSourcingRoutes } from './routes/forge-sourcing';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { Prisma } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  jsonSchemaTransform,
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { installStudioReleasePeer } from './auth/studio-release-peer';
import { studioV4ReleaseRoutes } from './routes/studio-v4-releases';
import { randomUUID } from 'node:crypto';
import './auth/actor';
import { z } from 'zod';
import { consoleOidcRoutes } from './auth/console-oidc';
import { rbacPlugin } from './auth/rbac';
import { pilotGrantConfig } from './auth/delegated-pilot';
import { anvilAudience, googleIdTokenProvider, GoogleServiceIdentityVerifier, type ServiceIdentityVerifier } from './anvil/service-identity';
import type { Config } from './config';
import type { Db } from './db';
import { AppError } from './lib/errors';
import { authRoutes } from './routes/auth';
import { healthRoutes } from './routes/health';
import { jobDescriptionRoutes } from './routes/job-descriptions';
import { GoogleIdTokenVerifier, MockGoogleVerifier, type GoogleVerifier } from './candidate/google';
import { MockIdentityProvider, StripeIdentityProvider, type IdentityProvider } from './candidate/identity-provider';
import { defaultRuleAssistant, type PolicyRuleAssistant, policyAiModel } from './policy/rule-assistant';
import { MockProfileAssistant, profileModel, vertexProfileAssistant, type ProfileAssistant } from './candidate/profile-assistant';
import { MockSuitabilityEvaluator, vertexSuitabilityEvaluator, type SuitabilityEvaluator } from './candidate/suitability';
import { GcsStorage, stubScanner, type MalwareScanner, type ObjectStorage } from './candidate/storage';
import { defaultAdapters, type Adapters } from './policy/extraction/service';
import { policyRoutes } from './routes/policy';
import { policyProposalRoutes } from './routes/policy-proposals';
import { campaignRoutes } from './routes/campaigns';
import { journeyRoutes } from './routes/journey';
import { taskRoutes } from './routes/tasks';
import { taskReviewRoutes } from './routes/task-review';
import { anvilRoutes } from './routes/anvil';
import { datasetRoutes } from './routes/dataset';
import { draftingRoutes } from './routes/drafting';
import { documentDraftRoutes, type Background } from './routes/document-draft';
import { v4TaskAuthoringRoutes } from './routes/v4-task-authoring';
import { calibrationLabellingRoutes } from './routes/calibration-labelling';
import { calibrationWriterRoutes } from './routes/calibration-writer';
import { defaultV4TaskAuthor, type V4TaskAuthor } from './benchmark-v3/v4-task-authoring';
import { MockDocumentAuthor, VertexDocumentAuthor, type DocumentAuthor } from './tasks/document-draft/author';
import { partnerApiRoutes } from './routes/partner-api';
import { partnerPortalRoutes } from './routes/partner-portal';
import { supplyCandidateRoutes } from './routes/supply-candidate';
import { supplyInternalRoutes } from './routes/supply-internal';
import { secretBox } from './lib/secrets';
import { certAdminRoutes } from './routes/cert-admin';
import { certCandidateRoutes } from './routes/cert-candidate';
import { paymentCandidateRoutes, paymentRoutes } from './routes/payments';
import { supportRoutes } from './routes/support';
import { forgeHelpRoutes } from './routes/forge-help';
import { publicHelpRoutes } from './routes/public-help';
import { policyAnswerRoutes } from './routes/policy-answers';
import { ClaudeVertexSupportAssistant, GeminiSupportAssistant, MockSupportAssistant, supportModel, type SupportAssistant } from './support/assistant';
import { MockPayoutProvider, TrolleyPayoutProvider, type PayoutProvider } from './pay/provider';
import { ClaudeVertexCurriculumGenerator, MockCurriculumGenerator, type CurriculumGenerator } from './cert/generator';
import { MockSelfieCheck, StripeSelfieCheck, type SelfieCheck } from './cert/selfie';
import { ClaudeVertexTaskDrafter, MockTaskDrafter, type TaskDrafter } from './tasks/drafting/drafter';
import { rlRoutes } from './routes/rl';
import { g3rFixtureApprovalRoutes } from './routes/g3-r-fixture-approvals';
import { workRoutes } from './routes/work';
import { rubricRoutes } from './routes/rubric';
import { defaultRubricAssistant, type RubricAssistant } from './tasks/rubric/assistant';
import { defaultFieldSuggester, type FieldSuggester } from './tasks/suggestions/assistant';
import { defaultStepTranslator, type StepTranslator } from './tasks/steps/translator';
import { stepTranslateRoutes } from './routes/step-translate';
import { policyClauseRoutes } from './routes/policy-clauses';
import { pilotPolicySourceIntakeRoutes } from './routes/pilot-policy-source-intakes';
import { fieldCoachRoutes } from './routes/field-coach';
import { defaultFieldCoach, type FieldCoachModel } from './tasks/coach/field-coach';
import { coverageFromConfig, HttpCoverageClient, type StudioCoverageClient } from './anvil/coverage-client';
import { policyLibraryRoutes } from './routes/policy-library';
import { policyLibraryImportRoutes } from './routes/policy-library-import';
import { policyRuleCorrectionRoutes } from './routes/policy-rule-corrections';
import { v4SetupBriefRoutes } from './routes/v4-setup-brief';
import { v4SmeAuthoringRoutes } from './routes/v4-sme-authoring';
import { NoEnvironmentReader, StudioEnvironmentReader, type EnvironmentReader } from './anvil/studio-environment';
import { defaultV4Assistant, type V4Assistant } from './benchmark-v3/v4-assistant';
import { v4ProjectSetupRoutes } from './routes/v4-project-setup';
import { v4ExportRoutes } from './routes/v4-export';
import { projectSetupRoutes } from './routes/project-setup';
import { projectValueRoutes } from './routes/project-values';
import { delegatedPilotDraftRoutes } from './routes/delegated-pilot-drafts';
import { delegatedReviewReferenceRoutes } from './routes/delegated-review-reference';
import { smeSignoffRoutes } from './routes/sme-signoffs';
import type { StudioTaskAuthoring } from './benchmark-v3/task-draft';
import type { V3RunReviewClient } from './benchmark-v3/run-review';
import { contentRoutes } from './routes/content';
import { edgeCaseRequestRoutes } from './routes/edge-case-requests';
import { allowedWorkspaces, exportTargetRoutes } from './projects/export-target';
import { templateEditClosed, TEMPLATE_READ_ONLY_MESSAGE } from './templates/read-only';
import { defaultDispositionSuggester, type DispositionSuggester } from './policy/dispositions';
import { suggestionRoutes } from './routes/suggestions';
import { MemoryEmailSender, SmtpEmailSender, type EmailSender } from './lib/email';
import { HashingEmbeddingProvider, VertexEmbeddingProvider, type EmbeddingProvider } from './tasks/embeddings';
import { profileRoutes } from './routes/profile';
import { reviewRoutes } from './routes/review';
import { candidateAuthRoutes } from './routes/candidate-auth';
import { candidatePasswordRoutes } from './routes/candidate-password';
import { pilotUc1OwnerPasswordRoutes, pilotUc1OwnerPasswordScope } from './routes/pilot-uc1-owner-password';
import { candidateRoutes } from './routes/candidates';
import { opportunityRoutes } from './routes/opportunities';
import { reviewerRecruitmentRoutes } from './routes/reviewer-recruitment';
import { searchRoutes } from './routes/search';
import { projectExportRoutes } from './routes/project-export';
import { legacyProjectExportRoutes } from './routes/legacy-project-export';
import { StudioClient as LegacyStudioClient, studioConnected as legacyStudioConnected } from './anvil/legacy-studio-client';
import { benchmarkReviewRoutes } from './routes/benchmark-review';
import { smeNeedRoutes } from './routes/sme-needs';
import { taskPackageRoutes } from './routes/task-packages';
import { benchmarkRoutes } from './routes/benchmark';
import { ruleStudioRoutes } from './routes/rule-studio';
import { edgeOutcomeRoutes } from './routes/edge-outcomes';
import { RlGymClient, rlGymConnected, type FetchLike as OutboundFetch } from './anvil/rlgym-client';
import { StudioClient, StudioPublicationClient, studioConnected } from './anvil/studio-client';
import { StudioTruthClient } from './anvil/studio-truth-client';
import { taskTruthRoutes } from './routes/task-truth';
import { AnvilGatedValidator, PraxisPrecheckValidator, type AnvilTaskValidator } from './anvil/validator';
import { AnvilExportClient } from './anvil/export-client';
import { SearchService } from './search/service';
import type { IdSearch } from './lib/paging';
import { projectRoutes } from './routes/projects';
import { pinReleaseRoutes } from './routes/pin-releases';
import { templateMoveRoutes } from './routes/template-move';
import { staffingRoutes } from './routes/staffing';
import { OfflineGeocoder, type Geocoder } from './staffing/geocoder';
import { dbSelectionGate, type SelectionGate } from './staffing/selection-gate';
import { taxonomyRoutes } from './routes/taxonomy';
import { templateRoutes } from './routes/templates';
import { templateProfileRoutes } from './routes/template-profiles';
import { anvilTemplateRoutes } from './routes/anvil-templates';
import { metaCompilerRoutes } from './routes/meta-compiler';
import { metaCompilerRunRoutes } from './routes/meta-compiler-runs';
import { metaCompilerAssistantRoutes } from './routes/meta-compiler-assistant';
import { metaCompilerTestSetupRoutes } from './routes/meta-compiler-test-setup';
import { candidateStudioRoutes } from './routes/candidate-studio';
import { resolveDeps } from './meta-compiler/deps';
import { defaultDrafterFactory } from './meta-compiler/drafter';
import { defaultRunner } from './harbor/runner';
import type { MetaCompilerOverrides } from './meta-compiler/handlers';
import { userRoutes } from './routes/users';
import { tutorialVideoRoutes } from './routes/tutorial-videos';
import { defaultTutorialStorage, setTutorialMediaStorage, tutorialSettings } from './forge/tutorial-video';
import type { SignedUrlStorage } from './candidate/storage';

export interface AppDeps {
  config: Config;
  /** Calls to the new RL Gym and to Studio (tests pass a mock; tests never call a live service). */
  outboundFetch?: OutboundFetch;
  rlgymFetch?: OutboundFetch;
  studioFetch?: OutboundFetch;
  /** Anvil task validation for project export; defaults to Praxis's own pre-check until Anvil's API is connected. */
  anvilValidator?: AnvilTaskValidator;
  /** Keyless Anvil caller verification; tests inject one with local keys. */
  anvilIdentity?: ServiceIdentityVerifier;
  /** Praxis's own identity token for calls to Anvil (keyless, no static token); tests inject a stub. */
  anvilIdTokenProvider?: () => Promise<string>;
  db: Db;
  pingRedis: () => Promise<boolean>;
  logger?: boolean | Record<string, unknown>;
  /** Defaults: offline city table; the real selection gate (selected + onboarded + eligible). */
  geocoder?: Geocoder;
  selectionGate?: SelectionGate;
  /** Defaults follow config: real Google / Stripe when keys are set, local mocks otherwise. */
  google?: GoogleVerifier;
  identity?: IdentityProvider;
  /** The single v1 client candidates sign up under. Defaults to SEED_CLIENT_NAME, else the oldest client. */
  resolveClientId?: () => Promise<string>;
  /** SME profile assistant: PROFILE_MODEL on Vertex (Claude or Gemini) when configured, otherwise the local mock. */
  assistant?: ProfileAssistant;
  /** Evidence storage (GCS; the emulator locally) and malware scanning (stub in v1). */
  storage?: ObjectStorage;
  /** D2: private bucket of generated tutorial videos (signed addresses for SMEs, Reviewers and the Admin preview). */
  tutorialStorage?: SignedUrlStorage;
  scanner?: MalwareScanner;
  /** Suitability assessment (reviewer aid only): Claude on Vertex when configured, otherwise the local mock. */
  evaluator?: SuitabilityEvaluator;
  /** Invite email (SMTP / Mailpit locally, in-memory in tests) and near-duplicate embeddings (Vertex or hashing mock). */
  email?: EmailSender;
  embeddings?: EmbeddingProvider;
  /** M10b certification: course/test generator (Claude on Vertex or the mock) and the per-attempt selfie check. */
  curriculum?: CurriculumGenerator;
  selfie?: SelfieCheck;
  /** M10c payout provider: Trolley when configured, otherwise the mock. */
  payouts?: PayoutProvider;
  /** Support Bot: Claude on Vertex when configured, otherwise the local mock. */
  support?: SupportAssistant;
  /** Templates Meta-Compiler: drafters, Stream 1 functions and the Harbor runner. Defaults follow config. */
  metaCompiler?: MetaCompilerOverrides;
  /** Policy extraction providers. Defaults follow config (live calls only when POLICY_EXTRACTION_LIVE is on). */
  policyAdapters?: Adapters;
  /** Policy rule assistant (suggest + define): POLICY_AI_MODEL on Vertex when configured, otherwise the mock. */
  ruleAssistant?: PolicyRuleAssistant;
  /** "Fill from my answer" on the rule page (tests pass the stub). */
  answerFiller?: import('./policy/answers').AnswerFiller;
  /** Rubric wording assistant; null = off. Defaults from RUBRIC_AI_ENABLED (off by default; mock without Vertex). */
  rubricAssistant?: RubricAssistant | null;
  /** Field suggestions (FIELD_SUGGESTIONS_ENABLED): the model on Vertex when configured, otherwise the mock. */
  fieldSuggester?: FieldSuggester;
  /** D-016: business-language procedure → S5 steps. Defaults to the model in vertex mode, else the deterministic mock. */
  stepTranslator?: StepTranslator;
  /** E-001/E-002: Studio's coverage check (Validate). Not connected until Studio defines its endpoint. */
  coverageClient?: StudioCoverageClient;
  studioTaskAuthoring?: StudioTaskAuthoring;
  g3rFixtureTenantId?: string;
  v3RunReviewClient?: V3RunReviewClient;
  /** E-002 §1.3: suggested dispositions for candidate rules. */
  dispositionSuggester?: DispositionSuggester;
  /** D-027: field examples and "Check this" (model in vertex mode; null = rule-based only). */
  fieldCoach?: FieldCoachModel | null;
  /** E-027 §7 "Author with AI from my document": the model on Vertex when configured, otherwise the mock. */
  documentAuthor?: DocumentAuthor;
  /** I7: Author from a document on a Studio V4 task (the in-app model; the mock in tests). */
  v4TaskAuthor?: V4TaskAuthor;
  /** 20 Dec 2026: the in-app model for Setup proposals and SME scenarios (tests pass the mock). */
  v4Assistant?: V4Assistant;
  /** 20 Dec 2026: reads an environment version's tools from Studio (tests pass a fake). */
  environmentReader?: EnvironmentReader;
  /** 20 Dec 2026: where approved tool requests are sent (tests pass a fake; null = not connected). */
  toolRequestStudio?: StudioClient | null;
  projectJdWriter?: ProjectJdWriter;
  /** How its fit check and proposal run after the request (tests await them). */
  documentDraftBackground?: Background;
}

export function defaultSupport(config: Config): SupportAssistant {
  if (config.assistantMode !== 'vertex') return new MockSupportAssistant();
  // SUPPORT_MODEL takes the same forms as AUTHORING_MODEL; unset, it follows a Gemini AUTHORING_MODEL (QA), else Claude.
  const { vendor, model } = supportModel(config);
  if (vendor === 'gemini') return new GeminiSupportAssistant(model, { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION });
  return new ClaudeVertexSupportAssistant({ projectId: config.VERTEX_PROJECT_ID, region: config.VERTEX_LOCATION, model });
}

export function defaultPayouts(config: Config): PayoutProvider {
  return config.payoutMode === 'trolley'
    ? new TrolleyPayoutProvider({ accessKey: config.TROLLEY_ACCESS_KEY, secretKey: config.TROLLEY_SECRET_KEY, webhookSecret: config.TROLLEY_WEBHOOK_SECRET, apiUrl: config.TROLLEY_API_URL, widgetUrl: config.TROLLEY_WIDGET_URL, livemode: config.appEnv === 'production' })
    : new MockPayoutProvider(config.MOCK_SECRET, config.CANDIDATE_APP_URL);
}

/** M10b curriculum generator: Claude on Vertex (CERT_MODEL / CERT_BULK_MODEL) when configured, otherwise the mock. */
export function defaultCurriculum(config: Config): CurriculumGenerator {
  return config.assistantMode === 'vertex'
    ? new ClaudeVertexCurriculumGenerator({ projectId: config.VERTEX_PROJECT_ID, region: config.VERTEX_LOCATION, model: config.CERT_MODEL, bulkModel: config.CERT_BULK_MODEL })
    : new MockCurriculumGenerator();
}

export function defaultSelfie(config: Config): SelfieCheck {
  return config.identityMode === 'stripe' ? new StripeSelfieCheck(config.STRIPE_SECRET_KEY) : new MockSelfieCheck();
}

export function defaultEmail(config: Config): EmailSender {
  return config.emailMode === 'smtp'
    ? new SmtpEmailSender(config.EMAIL_FROM, { host: config.SMTP_HOST, port: config.SMTP_PORT, user: config.SMTP_USER, password: config.SMTP_PASSWORD })
    : new MemoryEmailSender();
}

export function defaultEmbeddings(config: Config): EmbeddingProvider {
  return config.assistantMode === 'vertex'
    ? new VertexEmbeddingProvider({ projectId: config.VERTEX_PROJECT_ID, location: config.EMBEDDING_LOCATION, model: config.EMBEDDING_MODEL })
    : new HashingEmbeddingProvider();
}

export function defaultAssistant(config: Config): ProfileAssistant {
  return config.assistantMode === 'vertex'
    ? vertexProfileAssistant(profileModel(config), { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION })
    : new MockProfileAssistant();
}

/** E-027 §7: the same model as the policy assistant and AI Extract's QA setting (POLICY_AI_MODEL, else a Gemini AUTHORING_MODEL). */
export function defaultDocumentAuthor(config: Config): DocumentAuthor {
  return config.assistantMode === 'vertex' ? new VertexDocumentAuthor(policyAiModel(config), { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION }) : new MockDocumentAuthor();
}

/** M9 task drafter: Claude on Vertex when configured, otherwise the deterministic local mock. */
export function defaultDrafter(config: Config): TaskDrafter {
  return config.assistantMode === 'vertex' ? new ClaudeVertexTaskDrafter({ projectId: config.VERTEX_PROJECT_ID, region: config.VERTEX_LOCATION }) : new MockTaskDrafter();
}

export function defaultEvaluator(config: Config): SuitabilityEvaluator {
  return config.assistantMode === 'vertex'
    ? vertexSuitabilityEvaluator(config.SUITABILITY_MODEL, { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION })
    : new MockSuitabilityEvaluator();
}

export function defaultStorage(config: Config): ObjectStorage {
  return new GcsStorage(config.EVIDENCE_BUCKET, config.GCS_EMULATOR_HOST ? { apiEndpoint: config.GCS_EMULATOR_HOST, projectId: config.GCS_PROJECT_ID } : {});
}

export function defaultGoogleVerifier(config: Config): GoogleVerifier {
  return config.candidateAuthMode === 'google' ? new GoogleIdTokenVerifier(config.GOOGLE_OAUTH_CLIENT_ID) : new MockGoogleVerifier(config.MOCK_SECRET);
}

export function defaultIdentityProvider(config: Config): IdentityProvider {
  return config.identityMode === 'stripe'
    ? new StripeIdentityProvider(config.STRIPE_SECRET_KEY, config.STRIPE_IDENTITY_WEBHOOK_SECRET)
    : new MockIdentityProvider(config.MOCK_SECRET, config.CANDIDATE_APP_URL);
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const storage = deps.storage ?? defaultStorage(deps.config);
  const tutorialStorage = deps.tutorialStorage ?? defaultTutorialStorage(deps.config);
  setTutorialMediaStorage(tutorialStorage);
  const selectionGate = deps.selectionGate ?? dbSelectionGate;
  const app = Fastify({
    logger: deps.logger ?? false,
    // The callback query holds a one-time authorization code and state.
    disableRequestLogging: deps.config.CONSOLE_AUTH_MODE === 'oidc',
    genReqId: (req) => {
      const incoming = req.headers['x-request-id'];
      return typeof incoming === 'string' && /^[\w-]{1,100}$/.test(incoming) ? incoming : randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler((definition) => {
    const schema = definition.schema as unknown as z.ZodTypeAny;
    return validatorCompiler({ ...definition,
      schema: definition.httpPart === 'body' && schema instanceof z.ZodObject && schema._def.unknownKeys === 'strip'
        ? schema.strict() : schema,
    });
  });
  app.setSerializerCompiler(serializerCompiler);

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-request-id', req.id);
  });

  app.setNotFoundHandler((req, reply) => reply.status(404).send({
    error: 'NOT_FOUND', message: 'This API route was not found.', requestId: String(req.id),
  }));
  app.addHook('onRequest', async (req) => {
    if (/%00/i.test(req.url) || req.url.includes('\0')) throw new AppError(400, 'INVALID_ADDRESS', 'This address contains an invalid character.');
  });
  // D-024: templates are read-only in Authoring (Studio releases only); the editor and builder routes are closed.
  if (!deps.config.TEMPLATE_EDITING_ENABLED)
    app.addHook('onRequest', async (req) => {
      if (templateEditClosed(req.method, req.url)) throw new AppError(403, 'TEMPLATES_READ_ONLY', TEMPLATE_READ_ONLY_MESSAGE);
    });

  app.setErrorHandler((err, req, reply) => {
    const requestId = String(req.id);
    if (err instanceof AppError) {
      return reply
        .status(err.statusCode)
        .send({ error: err.code, message: err.message, requestId, ...(err.details !== undefined ? { details: err.details } : {}) });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return reply.status(409).send({ error: 'CONFLICT', message: 'A record with these values already exists', requestId });
    }
    if ((err instanceof Prisma.PrismaClientKnownRequestError || err instanceof Prisma.PrismaClientUnknownRequestError) &&
      err.message.includes('This Studio template version is retired. Choose an active version.')) {
      return reply.status(409).send({ error: 'CONFLICT', message: 'This Studio template version is retired. Choose an active version.', requestId });
    }
    const e = err as { validation?: unknown; statusCode?: number; code?: string; message: string };
    if (hasZodFastifySchemaValidationErrors(err)) {
      const fields = [...new Set(err.validation.flatMap((v) => v.params.issue.code === 'unrecognized_keys'
        ? v.params.issue.keys : v.params.issue.path.map(String)).filter((v) => /^[a-zA-Z0-9_.-]{1,60}$/.test(v)))].slice(0, 10);
      const unknown = err.validation.some((v) => v.params.issue.code === 'unrecognized_keys');
      const message = fields.length ? `${unknown ? 'Unknown fields' : 'Check these fields'}: ${fields.join(', ')}.` : 'Some values are invalid. Check the fields and try again.';
      return reply.status(400).send({ error: 'VALIDATION_FAILED', message, requestId, details: { fields } });
    }
    if (e.validation) {
      return reply.status(400).send({ error: 'VALIDATION_FAILED', message: 'Some values are invalid. Check the fields and try again.', requestId });
    }
    if (e.statusCode && e.statusCode < 500) {
      const code = e.statusCode === 413 ? 'REQUEST_TOO_LARGE' : e.statusCode === 429 ? 'RATE_LIMITED' : 'BAD_REQUEST';
      const message = e.statusCode === 413 ? 'This request is too large. Reduce its size and try again.' : e.statusCode === 429 ? 'Too many requests. Wait a minute and try again.' : 'This request could not be read. Check its contents and try again.';
      return reply.status(e.statusCode).send({ error: code, message, requestId });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({ error: 'INTERNAL', message: 'Something went wrong', requestId });
  });

  installStudioReleasePeer(app, deps.config);
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 + 1, files: 1, fields: 5 } });
  await app.register(cors, {
    origin: deps.config.CORS_ORIGINS,
    credentials: true,
    allowedHeaders: ['content-type', 'idempotency-key', 'x-request-id'],
  });
  await app.register(rateLimit, { global: false });
  // Security headers on every API response (hardening before external testing, 27 Sep 2026). Responses are
  // personal, so they are never cached; /docs (Swagger UI) keeps its own scripts and is not given the strict CSP.
  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    if (deps.config.COOKIE_SECURE) reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    if (!req.url.startsWith('/docs')) {
      if (!reply.hasHeader('content-security-policy')) reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'");
      if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    }
  });
  await app.register(swagger, {
    openapi: {
      info: { title: 'ADI Praxis API', version: '0.1.0' },
      servers: [{ url: '/' }],
      components: {
        securitySchemes: {
          session: { type: 'apiKey', in: 'cookie', name: 'praxis_session' },
          candidateSession: { type: 'apiKey', in: 'cookie', name: 'praxis_candidate' },
          partnerSession: { type: 'apiKey', in: 'cookie', name: 'praxis_partner' },
          serviceToken: { type: 'http', scheme: 'bearer', bearerFormat: 'API key' },
          partnerOAuth: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: '/partner/v1/oauth/token', scopes: { 'requisitions:read': 'Read requisitions', 'candidates:read': 'Read candidates and placements', 'candidates:write': 'Submit or withdraw candidates' } } } },
        },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });
  // Keyless Anvil -> Praxis (K6): on only when the audience, subject and account are all configured.
  const anvilIdentity = deps.anvilIdentity ?? (deps.config.ANVIL_INBOUND_AUDIENCE && deps.config.ANVIL_CALLER_SUBJECT && deps.config.ANVIL_CALLER_SERVICE_ACCOUNT
    ? new GoogleServiceIdentityVerifier({ audience: deps.config.ANVIL_INBOUND_AUDIENCE, subject: deps.config.ANVIL_CALLER_SUBJECT, email: deps.config.ANVIL_CALLER_SERVICE_ACCOUNT })
    : undefined);
  const pilotGrant = pilotGrantConfig(deps.config.DELEGATED_PILOT_ACTOR_GRANT);
  await app.register(rbacPlugin, {
    db: deps.db, anvilIdentity,
    exportPeer: deps.config.C4_ANVIL_EXPORT_PEER_SHA256 ? {
      sha256: deps.config.C4_ANVIL_EXPORT_PEER_SHA256,
      clientId: deps.config.C4_ANVIL_EXPORT_PEER_CLIENT_ID,
      workspace: deps.config.RLGYM_WORKSPACE,
    } : undefined,
    consoleOidc: deps.config.CONSOLE_AUTH_MODE === 'oidc' ? {
      issuer: deps.config.OIDC_ISSUER,
      clientId: deps.config.OIDC_CLIENT_ID,
      origin: deps.config.OIDC_CONSOLE_ORIGIN,
    } : undefined,
    anvilPilotStop: deps.config.ANVIL_CREDENTIAL_NOT_AFTER ? new Date(deps.config.ANVIL_CREDENTIAL_NOT_AFTER) : null,
    pilot: {
      config: pilotGrant,
      enabled: deps.config.DELEGATED_PILOT_ACTOR_ENABLED === 'true',
      local: deps.config.appEnv === 'local',
    },
  });

  app.addHook('preHandler', async (req) => guardArchiveWrite(deps.db, req));

  await app.register(healthRoutes, { db: deps.db, pingRedis: deps.pingRedis });
  await app.register(
    async (v1) => {
      // Which build is running (testers put this in defect reports). Set by the deploy; "local" otherwise.
      v1.get('/version', { config: { access: 'public' }, schema: { tags: ['health'] } }, async () => ({ build: process.env.PRAXIS_BUILD || 'local', commit: process.env.PRAXIS_COMMIT || null, env: deps.config.appEnv, ai: deps.config.assistantMode }));
      v1.get('/openapi.json', { config: { access: 'public' }, schema: { hide: true } }, async () => app.swagger());
      await v1.register(publicHelpRoutes);
      await v1.register(authRoutes, { db: deps.db, config: deps.config });
      if (deps.config.CONSOLE_AUTH_MODE === 'oidc') {
        await v1.register(consoleOidcRoutes, { db: deps.db, config: deps.config });
      }
      const searchService = new SearchService(deps.db, deps.embeddings ?? defaultEmbeddings(deps.config));
      const idSearch: IdSearch = async (actor, type, q) => (await searchService.search(actor, type, q, 1)).ids;
      await v1.register(userRoutes, { db: deps.db, search: idSearch });
      if (deps.config.STUDIO_RELEASE_PEER_SHA256) await v1.register(studioV4ReleaseRoutes, { db: deps.db });
      await v1.register(templateRoutes, {
        db: deps.db, tutorial: tutorialSettings(deps.config),
        studio: new StudioPublicationClient(
          deps.config.STUDIO_API_URL, deps.config.STUDIO_INBOX_KEY, deps.studioFetch ?? deps.outboundFetch,
        ),
      });
      await v1.register(tutorialVideoRoutes, { db: deps.db, settings: tutorialSettings(deps.config), storage: tutorialStorage });
      await v1.register(projectExportRoutes, { db: deps.db, storage, validator: deps.anvilValidator ?? (deps.config.ANVIL_EXPORT_BASE_URL ? new AnvilGatedValidator(new AnvilExportClient(deps.config.ANVIL_EXPORT_BASE_URL, deps.anvilIdTokenProvider ?? googleIdTokenProvider(anvilAudience(deps.config.ANVIL_EXPORT_BASE_URL, deps.config.ANVIL_OUTBOUND_AUDIENCE)))) : new PraxisPrecheckValidator()) });
      const legacyGymSettings = { apiUrl: deps.config.RLGYM_API_URL, workspace: deps.config.RLGYM_WORKSPACE, key: deps.config.RLGYM_FORGE_CLIENT_KEY };
      const legacyGym = rlGymConnected(legacyGymSettings) ? new RlGymClient(legacyGymSettings, deps.rlgymFetch ?? deps.outboundFetch) : null;
      await v1.register(legacyProjectExportRoutes, { db: deps.db, rlgym: legacyGym });
      await v1.register(benchmarkReviewRoutes, { db: deps.db, rlgym: legacyGym });
      await v1.register(ruleStudioRoutes, { db: deps.db, config: deps.config });
      const legacyStudioSettings = { apiUrl: deps.config.STUDIO_API_URL, key: deps.config.STUDIO_INBOX_KEY, tenantId: deps.config.STUDIO_TENANT_ID, serviceActorId: deps.config.STUDIO_SERVICE_ACTOR_ID };
      const legacyStudio = legacyStudioConnected(legacyStudioSettings) ? new LegacyStudioClient(legacyStudioSettings, deps.studioFetch ?? deps.outboundFetch) : null;
      await v1.register(smeNeedRoutes, { db: deps.db, studio: legacyStudio });
      await v1.register(templateProfileRoutes, { db: deps.db });
      await v1.register(taskPackageRoutes, { db: deps.db });
      const st = { apiUrl: deps.config.STUDIO_API_URL, key: deps.config.STUDIO_INBOX_KEY, tenantId: deps.config.STUDIO_TENANT_ID, actorId: deps.config.STUDIO_ACTOR_ID, actorRoles: deps.config.STUDIO_ACTOR_ROLES };
      const studio = studioConnected(st) ? new StudioClient(st, deps.outboundFetch) : null;
      const truthKey = deps.config.STUDIO_AUTHORING_TRUTH_KEY;
      const studioTruth = st.apiUrl && truthKey ? new StudioTruthClient(st.apiUrl, truthKey, deps.studioFetch ?? deps.outboundFetch) : null;
      {
        const rl = { apiUrl: deps.config.RLGYM_API_URL, workspace: deps.config.RLGYM_WORKSPACE, key: deps.config.RLGYM_FORGE_CLIENT_KEY };
        await v1.register(benchmarkRoutes, { db: deps.db, pilotGrant, v3ReviewClient: deps.v3RunReviewClient, workspaces: allowedWorkspaces(deps.config), rlgym: rlGymConnected(rl) ? new RlGymClient(rl, deps.outboundFetch) : null, studio, ...(deps.coverageClient ? { coverage: deps.coverageClient } : studioConnected(st) ? (() => { const c = coverageFromConfig(deps.config, deps.outboundFetch); return c ? { coverage: c } : {}; })() : {}) });
        // E-021 step 6 and E-022: each project's own RL Gym workspace, and the content Authoring owns (read by Studio and the RL Gym).
        await v1.register(exportTargetRoutes, { db: deps.db, defaultWorkspace: deps.config.RLGYM_WORKSPACE || null, allowed: allowedWorkspaces(deps.config) });
        await v1.register(v4ExportRoutes, { db: deps.db, storage, defaultWorkspace: deps.config.RLGYM_WORKSPACE || null, rlgym: legacyGym });
        await v1.register(contentRoutes, { db: deps.db });
        await v1.register(edgeCaseRequestRoutes, { db: deps.db, studio });
        await v1.register(edgeOutcomeRoutes, { db: deps.db, studio, truth: studioTruth });
        await v1.register(anvilTemplateRoutes, { db: deps.db, studio, anvil: { environment: deps.config.ANVIL_ENVIRONMENT, exportBaseUrl: deps.config.ANVIL_EXPORT_BASE_URL } });
      }
      if (deps.config.NODE_ENV === 'test' && deps.g3rFixtureTenantId) {
        await v1.register(g3rFixtureApprovalRoutes, { db: deps.db, tenantId: deps.g3rFixtureTenantId });
      }
      await v1.register(metaCompilerRoutes, { db: deps.db, config: deps.config });
      const drafters = deps.metaCompiler?.drafters ?? defaultDrafterFactory(deps.config);
      const mcDeps = resolveDeps(deps.metaCompiler?.deps);
      const runner = deps.metaCompiler?.runner ?? defaultRunner(deps.config, storage);
      await v1.register(metaCompilerRunRoutes, { db: deps.db, config: deps.config, storage, drafters, deps: mcDeps, runner });
      await v1.register(metaCompilerAssistantRoutes, { db: deps.db, config: deps.config, drafters });
      await v1.register(metaCompilerTestSetupRoutes, { db: deps.db, config: deps.config, storage, drafters, deps: mcDeps, runner });
      await v1.register(taxonomyRoutes, { db: deps.db });
      await v1.register(jobDescriptionRoutes, { db: deps.db });
      await v1.register(projectRoutes, { db: deps.db, search: idSearch, studio, jdWriter: deps.projectJdWriter ?? defaultProjectJdWriter(deps.config, policyAiModel(deps.config)) });
      await v1.register(pinReleaseRoutes, {
        db: deps.db, secret: deps.config.RLGYM_PIN_RELEASE_SECRET, workspace: deps.config.RLGYM_WORKSPACE,
      });
      await v1.register(templateMoveRoutes, { db: deps.db });
      await v1.register(staffingRoutes, {
        db: deps.db,
        config: deps.config,
        geocoder: deps.geocoder ?? new OfflineGeocoder(),
        selectionGate,
      });
      await v1.register(candidateRoutes, { db: deps.db });
      await v1.register(opportunityRoutes, { db: deps.db, config: deps.config });
      await v1.register(reviewerRecruitmentRoutes, { db: deps.db });
      await v1.register(searchRoutes, { service: searchService });
      await v1.register(campaignRoutes, { db: deps.db, config: deps.config });
      await v1.register(profileRoutes, {
        db: deps.db,
        requireLiveIdentity: deps.config.requireLiveIdentity,
        assistant: deps.assistant ?? defaultAssistant(deps.config),
        storage,
        scanner: deps.scanner ?? stubScanner,
      });
      await v1.register(reviewRoutes, { db: deps.db, evaluator: deps.evaluator ?? defaultEvaluator(deps.config), storage });
      await v1.register(journeyRoutes, { db: deps.db, config: deps.config, selectionGate });
      const studioAuthoring: StudioTaskAuthoring | undefined = deps.studioTaskAuthoring ?? (studio ? {
        view: (bundle) => studio.readV3AuthoringView(bundle),
        compile: (bundle, input) => studio.validateV3Procedure(bundle, input),
        coverageRows: (bundle) => studio.readV3CoverageRows(bundle),
      } : undefined);
      // The tools of an environment version, from Studio: shown on the SME task screen and checked before Submit.
      const environmentReader = deps.environmentReader ?? (deps.config.STUDIO_API_URL && deps.config.STUDIO_INBOX_KEY
        ? new StudioEnvironmentReader(deps.config.STUDIO_API_URL, deps.config.STUDIO_INBOX_KEY, deps.studioFetch ?? deps.outboundFetch) : new NoEnvironmentReader());
      await v1.register(workRoutes, {
        db: deps.db, selectionGate, embeddings: deps.embeddings ?? defaultEmbeddings(deps.config),
        rubricEnabled: deps.config.RUBRIC_RECOMMENDATIONS_ENABLED, suggestionsEnabled: deps.config.FIELD_SUGGESTIONS_ENABLED,
        studioAuthoring, environments: environmentReader,
      });
      await v1.register(fieldCoachRoutes, { db: deps.db, coach: deps.fieldCoach !== undefined ? deps.fieldCoach : defaultFieldCoach(deps.config) });
      await v1.register(stepTranslateRoutes, { db: deps.db, translator: deps.stepTranslator ?? defaultStepTranslator(deps.config) });
      if (deps.config.FIELD_SUGGESTIONS_ENABLED) await v1.register(suggestionRoutes, { db: deps.db, selectionGate, suggester: deps.fieldSuggester ?? defaultFieldSuggester(deps.config) });
      if (deps.config.RUBRIC_RECOMMENDATIONS_ENABLED) await v1.register(rubricRoutes, { db: deps.db, selectionGate, assistant: deps.rubricAssistant !== undefined ? deps.rubricAssistant : defaultRubricAssistant(deps.config) });
      await v1.register(candidateStudioRoutes, { db: deps.db, config: deps.config, storage, deps: resolveDeps(deps.metaCompiler?.deps), selectionGate, embeddings: deps.embeddings ?? defaultEmbeddings(deps.config), faults: deps.metaCompiler?.studioFaults });
      await v1.register(taskReviewRoutes, { db: deps.db, embeddings: deps.embeddings ?? defaultEmbeddings(deps.config) });
      await v1.register(modelProviderRoutes, { db: deps.db, config: deps.config });
      await v1.register(conversationRoutes, { db: deps.db, selectionGate, dailyModelCallCap: deps.config.AUTHORING_DAILY_CALL_CAP, suggestionsEnabled: deps.config.FIELD_SUGGESTIONS_ENABLED });
      await v1.register(draftingRoutes, { db: deps.db, storage, scanner: deps.scanner ?? stubScanner, selectionGate });
      await v1.register(documentDraftRoutes, { db: deps.db, storage, scanner: deps.scanner ?? stubScanner, selectionGate, author: deps.documentAuthor ?? defaultDocumentAuthor(deps.config), background: deps.documentDraftBackground, log: (msg, extra) => v1.log.warn(extra, msg) });
      await v1.register(v4TaskAuthoringRoutes, { db: deps.db, environments: environmentReader, storage, scanner: deps.scanner ?? stubScanner, selectionGate, author: deps.v4TaskAuthor ?? defaultV4TaskAuthor(deps.config, policyAiModel(deps.config)), background: deps.documentDraftBackground, log: (msg, extra) => v1.log.warn(extra, msg) });
      // M4: labelling narratives for the RL Gym's wording judge (pushed and read back over the RL Gym link).
      await v1.register(calibrationLabellingRoutes, { db: deps.db });
      await v1.register(calibrationWriterRoutes, { db: deps.db, config: deps.config });
      await v1.register(policyLibraryRoutes, {
        db: deps.db, storage, requirements: studio ? (bundleSha256) => studio.readProjectValueRequirements(bundleSha256) : undefined,
      });
      await v1.register(policyLibraryImportRoutes, { db: deps.db, storage });
      await v1.register(policyRuleCorrectionRoutes, { db: deps.db, storage, rlgym: legacyGym });
      const v4Assistant = deps.v4Assistant ?? defaultV4Assistant(deps.config, policyAiModel(deps.config));
      await v1.register(v4SetupBriefRoutes, { db: deps.db, storage, assistant: v4Assistant, log: (msg, extra) => v1.log.warn(extra, msg) });
      const toolStudioSettings = { apiUrl: deps.config.STUDIO_API_URL, key: deps.config.STUDIO_INBOX_KEY, tenantId: deps.config.STUDIO_TENANT_ID, actorId: deps.config.STUDIO_ACTOR_ID, actorRoles: deps.config.STUDIO_ACTOR_ROLES };
      await v1.register(v4SmeAuthoringRoutes, { db: deps.db, selectionGate, assistant: v4Assistant, environments: environmentReader, studio: deps.toolRequestStudio !== undefined ? deps.toolRequestStudio : studioConnected(toolStudioSettings) ? new StudioClient(toolStudioSettings, deps.outboundFetch) : null });
      await v1.register(v4ProjectSetupRoutes, { db: deps.db, storage, scanner: deps.scanner ?? stubScanner, maxPages: deps.config.policy.maxPages });
      await v1.register(projectSetupRoutes, { db: deps.db, config: deps.config, storage, scanner: deps.scanner ?? stubScanner, studio });
      await v1.register(smeSignoffRoutes, { db: deps.db });
      await v1.register(taskTruthRoutes, { db: deps.db, truth: studioTruth });
      await v1.register(delegatedPilotDraftRoutes, { db: deps.db, authoring: studioAuthoring });
      await v1.register(delegatedReviewReferenceRoutes, { db: deps.db, studio });
      await v1.register(projectValueRoutes, {
        db: deps.db,
        requirements: studio ? (bundleSha256) => studio.readProjectValueRequirements(bundleSha256) : undefined,
      });
      await v1.register(policyClauseRoutes, {
        db: deps.db, storage, dispositions: deps.dispositionSuggester ?? defaultDispositionSuggester(deps.config),
        coverage: deps.coverageClient ?? coverageFromConfig(deps.config, deps.outboundFetch),
        factProjection: studio ? (bundleSha256) => studio.readV3PolicyFactProjection(bundleSha256) : undefined,
      });
      await v1.register(policyRoutes, { db: deps.db, config: deps.config, storage, scanner: deps.scanner ?? stubScanner, adapters: deps.policyAdapters ?? defaultAdapters(deps.config.policy), assistant: deps.ruleAssistant ?? defaultRuleAssistant(deps.config) });
      await v1.register(pilotPolicySourceIntakeRoutes, { db: deps.db, storage, scanner: deps.scanner ?? stubScanner, maxPages: deps.config.policy.maxPages });
      await v1.register(policyAnswerRoutes, { db: deps.db, config: deps.config, storage, ...(deps.answerFiller ? { filler: deps.answerFiller } : {}) });
      await v1.register(policyProposalRoutes, { db: deps.db, config: deps.config, storage, scanner: deps.scanner ?? stubScanner, selectionGate });
      // M10 SME supply: nothing is registered with the flag off (docs/SME-SUPPLY.md section 13).
      if (deps.config.SME_SUPPLY_ENABLED) {
        const email = deps.email ?? defaultEmail(deps.config);
        await v1.register(supplyInternalRoutes, { db: deps.db });
        await v1.register(partnerPortalRoutes, { db: deps.db, config: deps.config, email, box: secretBox(deps.config) });
        await v1.register(supplyCandidateRoutes, { db: deps.db, config: deps.config });
        const box = secretBox(deps.config);
        const gen = deps.curriculum ?? defaultCurriculum(deps.config);
        const embeddings = deps.embeddings ?? defaultEmbeddings(deps.config);
        await v1.register(certAdminRoutes, { db: deps.db, storage, box });
        const payouts = deps.payouts ?? defaultPayouts(deps.config);
        await v1.register(paymentRoutes, { db: deps.db, config: deps.config, payouts });
        await v1.register(paymentCandidateRoutes, { db: deps.db, payouts });
        await v1.register(certCandidateRoutes, { db: deps.db, config: deps.config, gen, box, embeddings, selfie: deps.selfie ?? defaultSelfie(deps.config), storage });
      }
      const support = deps.support ?? defaultSupport(deps.config);
      await v1.register(supportRoutes, { assistant: support, partnerPortal: deps.config.SME_SUPPLY_ENABLED });
      await v1.register(forgeHelpRoutes, { db: deps.db, assistant: support, coverage: deps.coverageClient ?? coverageFromConfig(deps.config, deps.outboundFetch) });
      await v1.register(datasetRoutes, { db: deps.db });
      await v1.register(anvilRoutes, { db: deps.db, storage });
      await v1.register(rlRoutes, { db: deps.db });
      await v1.register(forgeSettingsRoutes, { db: deps.db, config: deps.config });
      await v1.register(forgeSourcingRoutes, { db: deps.db, config: deps.config, storage, scanner: deps.scanner ?? stubScanner, email: deps.email ?? defaultEmail(deps.config) });
      await v1.register(forgeReviewRoutes, { db: deps.db });
      await v1.register(forgeCandidateRoutes, { db: deps.db, config: deps.config });
      await v1.register(taskRoutes, { db: deps.db, config: deps.config, email: deps.email ?? defaultEmail(deps.config) });
      const resolveClientId =
        deps.resolveClientId ??
        (async () => {
          const byName = await deps.db.client.findFirst({ where: { name: process.env.SEED_CLIENT_NAME || 'ADI-Labs' } });
          const c = byName ?? (await deps.db.client.findFirst({ orderBy: { createdAt: 'asc' } }));
          if (!c) throw new Error('No client configured; run the seed');
          return c.id;
        });
      await v1.register(candidateAuthRoutes, {
        db: deps.db,
        config: deps.config,
        google: deps.google ?? defaultGoogleVerifier(deps.config),
        identity: deps.identity ?? defaultIdentityProvider(deps.config),
        resolveClientId,
      });
      await v1.register(candidatePasswordRoutes, { db: deps.db, config: deps.config, email: deps.email ?? defaultEmail(deps.config), resolveClientId });
      const ownerPasswordScope = pilotUc1OwnerPasswordScope(deps.config.PILOT_UC1_OWNER_PASSWORD_SCOPE, deps.config.appEnv, deps.config.API_PORT);
      if (ownerPasswordScope) await v1.register(pilotUc1OwnerPasswordRoutes, { db: deps.db, scope: ownerPasswordScope, resolveClientId });
    },
    { prefix: '/api/v1' },
  );

  // M10 Partner API v1 for partners' systems (OAuth2 client credentials), only with SME supply enabled.
  if (deps.config.SME_SUPPLY_ENABLED) {
    await app.register(partnerApiRoutes, { prefix: '/partner/v1', db: deps.db, config: deps.config, email: deps.email ?? defaultEmail(deps.config) });
  }

  return app;
}
