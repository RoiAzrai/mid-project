"use server";

// The clinic's medical sources. The browser gets the S3 upload form and a short download link, never a
// token or a service URL. A file's text is never logged, never in an error and never in a URL.
import { ApiError } from "../../../lib/api/client";
import {
  createMedicalSource,
  deleteMedicalSource,
  finishMedicalSource,
  getMedicalSourceUrl,
} from "../../../lib/api/records";
import type { MedicalSource } from "../../../lib/api/schemas";
import { withSession } from "../../../lib/session";
import {
  contentTypeFor,
  isSourceId,
  newSourceProblem,
  SOURCE_MESSAGES,
  sourceErrorText,
  type SourceStep,
} from "../../../lib/medical-sources";

export type SourceResult<T extends object = object> = ({ ok: true } & T) | { ok: false; message: string };

/** A 401 sends the user to /login; every other failure is a fixed Hebrew message. */
function run<T extends object>(step: SourceStep, work: (token: string) => Promise<T>): Promise<SourceResult<T>> {
  return withSession("therapist", async (session): Promise<SourceResult<T>> => {
    try {
      return { ok: true, ...(await work(session.token)) };
    } catch (error) {
      if (error instanceof ApiError && error.kind !== "unauthorized") {
        return { ok: false, message: sourceErrorText(step, error.kind, error.detail) };
      }
      throw error;
    }
  });
}

const refused = (message: string): { ok: false; message: string } => ({ ok: false, message });

export async function createMedicalSourceAction(input: {
  name: string;
  title: string;
  version: string;
  size: number;
}): Promise<SourceResult<{ id: string; url: string; fields: Record<string, string> }>> {
  // The same checks as the form, again: the action is a public endpoint.
  const problem = newSourceProblem(input);
  const contentType = contentTypeFor(input.name);
  if (problem !== null || contentType === null) return refused(problem ?? SOURCE_MESSAGES.badType);
  return run("create", async (token) => {
    const created = await createMedicalSource(token, {
      name: input.name,
      content_type: contentType,
      title: input.title.trim(),
      version: input.version.trim(),
    });
    return { id: created.id, url: created.upload.url, fields: created.upload.fields };
  });
}

export async function finishMedicalSourceAction(sourceId: string): Promise<SourceResult<{ source: MedicalSource }>> {
  if (!isSourceId(sourceId)) return refused(SOURCE_MESSAGES.gone);
  return run("finish", async (token) => ({ source: await finishMedicalSource(token, sourceId) }));
}

export async function deleteMedicalSourceAction(sourceId: string): Promise<SourceResult> {
  if (!isSourceId(sourceId)) return refused(SOURCE_MESSAGES.gone);
  return run("delete", async (token) => {
    await deleteMedicalSource(token, sourceId);
    return {};
  });
}

export async function downloadMedicalSourceAction(sourceId: string): Promise<SourceResult<{ url: string }>> {
  if (!isSourceId(sourceId)) return refused(SOURCE_MESSAGES.gone);
  return run("download", async (token) => ({ url: (await getMedicalSourceUrl(token, sourceId)).url }));
}
