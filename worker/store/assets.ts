// The static assets of the app: the output of the client build.

export function fetchAsset(env: Env, request: Request): Promise<Response> {
  return env.ASSETS.fetch(request);
}
