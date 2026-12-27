import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";

import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

// The Worker and the classes it exports, apart from the rest of its config, so the Durable Object
// bindings below can name the Worker they are in and get the types of its classes.
const worker = defineWorker({
  name: "releasebar",
  entrypoint,
  compatibilityDate: "2026-11-23",

  // Every Durable Object class that is live, with its storage. A class that is deleted, renamed or
  // moved keeps an entry that says so until a deploy reports it as stale.
  exports: {
    BuildCoordinator: exports.durableObject({ storage: "sqlite" }),
    RateLimiter: exports.durableObject({ storage: "sqlite" }),
    SummaryQuota: exports.durableObject({ storage: "sqlite" }),
    WebhookAdmission: exports.durableObject({ storage: "sqlite" }),
    WebhookProcessor: exports.durableObject({ storage: "sqlite" }),
  },
});

// This file holds no deployment of its own: no custom domain, admin logins or resource IDs.
// `pnpm run deploy` builds with Vite, which adds them from RELEASEBAR_* environment variables
// (see docs/self-hosting.md) to the config it writes for the deploy, in .cloudflare/output.
export default defineConfig({
  worker: {
    ...worker,
    workersDev: true,

    assets: {
      htmlHandling: "none",
      runWorkerFirst: true,
    },

    triggers: [
      triggers.scheduled({ schedule: "*/15 * * * *" }),
      triggers.queue({
        name: "releasebar-refresh",
        maxBatchSize: 1,
        maxBatchTimeout: 0,
        maxRetries: 10,
        deadLetterQueue: "releasebar-refresh-dlq",
        maxConcurrency: 5,
      }),
    ],

    env: {
      ANTHROPIC_SUMMARY_MODEL: bindings.text<string>("claude-haiku-5-5"),
      ASSETS: bindings.assets(),
      DASHBOARD_CACHE: bindings.kv(),
      // No database ID here: a deployment sets RELEASEBAR_D1_DATABASE_ID, and `pnpm run deploy`
      // refuses without it. cf would otherwise create the database itself on deploy, outside any
      // jurisdiction, and a jurisdiction can't be added to a database later. `pnpm run deploy`
      // applies the SQL files of `migrations/` to the database before it deploys the Worker.
      DB: bindings.d1({ name: "releasebar" }),
      REFRESH_QUEUE: bindings.queue({ name: "releasebar-refresh" }),
      // One class per kind of object; worker/runtime.ts names the instances. Every binding is
      // listed in `durableObjectBindings` of worker/store/bindings.ts, which scopes them to
      // RELEASEBAR_DO_JURISDICTION.
      BUILD_COORDINATOR: bindings.durableObject({ worker, exportName: "BuildCoordinator" }),
      RATE_LIMITER: bindings.durableObject({ worker, exportName: "RateLimiter" }),
      SUMMARY_QUOTA: bindings.durableObject({ worker, exportName: "SummaryQuota" }),
      WEBHOOK_ADMISSION: bindings.durableObject({ worker, exportName: "WebhookAdmission" }),
      WEBHOOK_PROCESSOR: bindings.durableObject({ worker, exportName: "WebhookProcessor" }),
    },

    observability: {
      enabled: true,
      headSamplingRate: 1,
      // Strips query strings from request URLs in logs and traces, such as the GitHub OAuth `code`
      // and `state` on /api/auth/callback.
      redactQueryString: true,

      // Invocation logs carry each request's headers and Cloudflare metadata, including the client
      // IP and location. Keep only the Worker's own logs, exceptions and errors, which Issues needs.
      logs: { enabled: true, invocationLogs: false },

      // Groups exceptions and failed invocations into Issues.
      issues: { enabled: true },

      // Traces of one invocation in twenty: enough to see where a request, a tick or a queue job
      // spends its time (KV, D1, the objects, GitHub) without a span for every call of every
      // invocation. Query strings are redacted in traces as in logs.
      traces: { enabled: true, headSamplingRate: 0.05 },
    },

    unsafe: {
      metadata: {
        // Deploys keep the plain-text variables set on the Worker in the dashboard, such as
        // GITHUB_APP_SLUG, and the secrets. cf has no setting for this, and without it each deploy
        // deletes every variable this configuration does not list. This list replaces cf's own,
        // which holds only the two secret types, so they are repeated here.
        keep_bindings: ["plain_text", "json", "secret_text", "secret_key"],
      },
    },
  },
});
