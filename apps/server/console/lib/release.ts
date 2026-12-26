/**
 * The images Motherbase builds that a project runs. They are released together
 * and share one tag, so a project is on one release, never on a mix.
 *
 * MinIO is not among them: it is a third-party image pinned by digest for the
 * whole server.
 */
export interface ProjectImages {
  API_IMAGE: string;
  EDGE_RUNTIME_IMAGE: string;
  POSTGRES_IMAGE: string;
}

export const PROJECT_IMAGE_KEYS = ['API_IMAGE', 'EDGE_RUNTIME_IMAGE', 'POSTGRES_IMAGE'] as const;

/**
 * The tag every build overwrites. A project on it has no version of its own:
 * it moves the next time its containers are recreated. setup.sh pins such
 * projects before each build; one that is still on it was never pinned.
 */
export const MOVING_TAG = '1.0.0';

const LOCAL_API_IMAGE = /^motherbase-api:([\w.-]+)$/;

export function imagesForTag(tag: string): ProjectImages {
  return {
    API_IMAGE: `motherbase-api:${tag}`,
    EDGE_RUNTIME_IMAGE: `motherbase-edge-runtime:${tag}`,
    POSTGRES_IMAGE: `motherbase-postgres:${tag}`,
  };
}

/** The release tag of an API image built by Motherbase, or null for an operator's own image. */
export function releaseTag(apiImage: string): string | null {
  return LOCAL_API_IMAGE.exec(apiImage)?.[1] ?? null;
}

/** `1.6.0` out of `1.6.0-3f2a9c1b7d4e`; null for the moving tag, which names no version. */
export function releaseVersion(tag: string | null): string | null {
  if (!tag || tag === MOVING_TAG) return null;
  return /^(\d+\.\d+\.\d+)-/.exec(tag)?.[1] ?? null;
}

/** What `.env.prod` says the project runs, completed for projects older than per-project images. */
export function projectImages(values: Map<string, string>): ProjectImages {
  const apiImage = values.get('API_IMAGE') || imagesForTag(MOVING_TAG).API_IMAGE;
  const siblings = imagesForTag(releaseTag(apiImage) ?? MOVING_TAG);
  return {
    API_IMAGE: apiImage,
    EDGE_RUNTIME_IMAGE: values.get('EDGE_RUNTIME_IMAGE') || siblings.EDGE_RUNTIME_IMAGE,
    POSTGRES_IMAGE: values.get('POSTGRES_IMAGE') || siblings.POSTGRES_IMAGE,
  };
}

/**
 * The images of a project whose API runs `apiImage`: the same release for all
 * three, or the server's database and edge runtime beside an operator's own API.
 */
export function imagesBeside(apiImage: string, server: ProjectImages): ProjectImages {
  if (apiImage === server.API_IMAGE) return server;
  const tag = releaseTag(apiImage);
  return tag ? imagesForTag(tag) : { ...server, API_IMAGE: apiImage };
}

/** The images this server hands to new projects and updates existing ones to. */
export function serverImages(env: Record<string, string | undefined>): ProjectImages {
  const fallback = imagesForTag(MOVING_TAG);
  return {
    API_IMAGE: env.API_IMAGE || fallback.API_IMAGE,
    EDGE_RUNTIME_IMAGE: env.EDGE_RUNTIME_IMAGE || fallback.EDGE_RUNTIME_IMAGE,
    POSTGRES_IMAGE: env.POSTGRES_IMAGE || fallback.POSTGRES_IMAGE,
  };
}
