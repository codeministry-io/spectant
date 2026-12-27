import type { SpecPageModel } from '../../../../../core/src/files';
import type { ApiResult } from '../api.service';

/** What several views read from the open spec's payload (`SpecPageModel`), each from one place. */

/** The constitution's lane names in its order; none until the spec route answers `ok`. */
export const laneNamesOf = (spec: ApiResult<SpecPageModel> | undefined): readonly string[] =>
  spec?.kind === 'ok' ? spec.body.lanes.map((lane) => lane.name) : [];

/** The command that moves the spec on; null without one or before the payload answers. */
export const nextCommandOf = (body: SpecPageModel | null): string | null => body?.head.nextCommand ?? null;

/** The number of notes; null while the payload has not answered or carries no count. */
export const noteCountOf = (body: SpecPageModel | null): number | null => body?.areas.notes.count ?? null;
