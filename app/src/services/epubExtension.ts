import { BookDoc } from '@/libs/document';
import { BookNote, HighlightColor, HighlightStyle } from '@/types/book';

export const EPUB_EXTENSION_SCHEMA = 'https://mybooks.top/ns/epub#extension';
export const EPUB_SOCIAL_SCHEMA = 'https://mybooks.top/ns/epub#social';
export const EPUB_EXTENSION_MEDIA_TYPE = 'application/vnd.mybooks.epub-extension+json';

export interface EpubExtensionVariant {
  id: string;
  hash: string;
  label?: string;
}

export interface EpubExtensionFiles {
  social?: string;
  style?: string;
}

export interface EpubExtension {
  schema: string;
  version: string;
  variant?: EpubExtensionVariant;
  files: EpubExtensionFiles;
  social?: EpubSocial;
}

export interface EpubProfile {
  id: string;
  nickname: string;
  avatar?: string;
}

export interface EpubAnnotationMeta {
  id: string;
  noteId?: string;
  author?: string;
  style?: HighlightStyle;
  color?: HighlightColor;
  note?: string;
  createdAt?: string;
  updatedAt?: string;
  unlocated?: boolean;
}

export interface EpubBottle {
  id: string;
  author: string;
  address: string;
  message: string;
  createdAt: string;
}

export interface EpubSocial {
  profiles: EpubProfile[];
  annotations: EpubAnnotationMeta[];
  bottles: EpubBottle[];
}

export interface SectionNotesOptions {
  getCfi: (range: Range) => string | null | undefined;
  profileById?: Map<string, EpubProfile>;
  annotationById?: Map<string, EpubAnnotationMeta>;
  resolveAvatar?: (avatarPath: string) => string;
}

const HIGHLIGHT_STYLES: HighlightStyle[] = ['highlight', 'underline', 'squiggly'];
const PRESET_COLORS = ['red', 'yellow', 'green', 'blue', 'violet'];
const ANNOTATION_ID_RE = /^[a-z0-9-]{1,40}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PROTOCOL_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const getOpfDir = (opfPath: string): string => {
  const idx = opfPath.lastIndexOf('/');
  return idx >= 0 ? opfPath.slice(0, idx + 1) : '';
};

export const isSafeExtensionRelativePath = (relPath: string): boolean => {
  if (typeof relPath !== 'string' || !relPath) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(relPath);
  } catch {
    return false;
  }
  if (!decoded || decoded.startsWith('/') || decoded.startsWith('\\')) return false;
  if (decoded.includes('\\') || PROTOCOL_RE.test(decoded)) return false;
  return decoded.split('/').some((segment) => segment !== '' && segment !== '.');
};

const normalizeArchivePath = (rawPath: string, baseDir: string): string | null => {
  if (!isSafeExtensionRelativePath(rawPath)) return null;
  const segments = `${baseDir}${decodeURIComponent(rawPath)}`.split('/');
  const resolved: string[] = [];
  for (const segment of segments) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }
  return resolved.length > 0 ? resolved.join('/') : null;
};

export const resolveExtensionPath = (
  bookDoc: Pick<BookDoc, 'opfPath'>,
  relPath: string,
): string | null => {
  if (!bookDoc.opfPath) return null;
  return normalizeArchivePath(relPath, getOpfDir(bookDoc.opfPath));
};

export const resolveExtensionPathCandidates = (
  bookDoc: Pick<BookDoc, 'opfPath'>,
  relPath: string,
): string[] => {
  const opfRelative = resolveExtensionPath(bookDoc, relPath);
  const rootRelative = normalizeArchivePath(relPath, '');
  return Array.from(new Set([opfRelative, rootRelative].filter((p): p is string => !!p)));
};

export async function loadExtensionResource(
  bookDoc: BookDoc,
  relPath: string,
): Promise<string | null> {
  const candidates = resolveExtensionPathCandidates(bookDoc, relPath);
  if (candidates.length === 0) {
    console.warn(`[epub-ext] skip path=${relPath} reason=extension.path_unsafe`);
    return null;
  }
  if (!bookDoc.loadText) {
    console.warn(`[epub-ext] skip path=${relPath} reason=extension.load_unavailable`);
    return null;
  }
  for (const absPath of candidates) {
    try {
      const text = await bookDoc.loadText(absPath);
      if (text !== null && text !== undefined) return text;
    } catch (error) {
      console.warn(`[epub-ext] read failed path=${absPath}`, error);
    }
  }
  console.warn(`[epub-ext] read failed paths=${candidates.join(',')}`);
  return null;
}

export async function resolveAvatarUrl(
  bookHash: string,
  bookDoc: BookDoc,
  avatarPath: string,
): Promise<string> {
  if (!avatarPath) return '';
  if (avatarPath.startsWith('blob:') || avatarPath.startsWith('data:')) return avatarPath;
  const candidates = resolveExtensionPathCandidates(bookDoc, avatarPath);
  if (candidates.length === 0 || !bookDoc.loadBlob) {
    console.warn(`[epub-ext] avatar miss hash=${bookHash} path=${avatarPath}`);
    return '';
  }
  for (const absPath of candidates) {
    try {
      const blob = await bookDoc.loadBlob(absPath);
      if (blob) return URL.createObjectURL(blob);
    } catch (error) {
      console.warn(`[epub-ext] avatar read failed hash=${bookHash} path=${absPath}`, error);
    }
  }
  console.warn(`[epub-ext] avatar miss hash=${bookHash} paths=${candidates.join(',')}`);
  return '';
}

const resolveCandidatePath = (bookDoc: BookDoc, rawPath: string): string | null => {
  if (!rawPath) return null;
  return resolveExtensionPath(bookDoc, rawPath);
};

const discoverExtensionCandidates = (bookDoc: BookDoc): string[] => {
  const candidates: string[] = [];
  const opf = bookDoc.resources?.opf;
  if (opf) {
    const metaProp = opf.querySelector('meta[property="mybooks:extension"]')?.textContent?.trim();
    if (metaProp) {
      const resolved = resolveCandidatePath(bookDoc, metaProp);
      if (resolved) candidates.push(resolved);
    }
    const metaName = opf
      .querySelector('meta[name="mybooks:extension"]')
      ?.getAttribute('content')
      ?.trim();
    if (metaName) {
      const resolved = resolveCandidatePath(bookDoc, metaName);
      if (resolved) candidates.push(resolved);
    }
    const manifestItems = (bookDoc.resources?.manifest ?? []).filter(
      (item) => item.mediaType === EPUB_EXTENSION_MEDIA_TYPE && item.href,
    );
    if (manifestItems.length > 1) {
      console.warn(
        `[epub-ext] multiple manifest extension items=${manifestItems.length} using first`,
      );
    }
    if (manifestItems.length > 0) {
      const preferred =
        manifestItems.find(
          (item) => item.id === 'mybooks-extension' || item.href?.endsWith('extension.json'),
        ) ?? manifestItems[0];
      if (preferred?.href) {
        for (const resolved of resolveExtensionPathCandidates(bookDoc, preferred.href)) {
          candidates.push(resolved);
        }
      }
    }
  }
  for (const resolved of resolveExtensionPathCandidates(bookDoc, 'mybooks/extension.json')) {
    candidates.push(resolved);
  }
  return candidates.filter((path, index) => candidates.indexOf(path) === index);
};

interface LoadedExtensionText {
  path: string;
  text: string;
}

const findExtensionText = async (bookDoc: BookDoc): Promise<LoadedExtensionText | null> => {
  for (const candidate of discoverExtensionCandidates(bookDoc)) {
    if (!bookDoc.loadText) continue;
    try {
      const text = await bookDoc.loadText(candidate);
      if (text && text.trim().length > 0) return { path: candidate, text };
    } catch (error) {
      console.warn(`[epub-ext] read failed path=${candidate}`, error);
    }
  }
  return null;
};

interface RawExtension {
  schema?: unknown;
  version?: unknown;
  files?: unknown;
  variant?: unknown;
}

interface RawExtensionFiles {
  social?: unknown;
  style?: unknown;
}

interface RawExtensionVariant {
  id?: unknown;
  hash?: unknown;
  label?: unknown;
}

interface RawProfile {
  id?: unknown;
  nickname?: unknown;
  avatar?: unknown;
}

interface RawAnnotation {
  id?: unknown;
  noteId?: unknown;
  author?: unknown;
  style?: unknown;
  color?: unknown;
  note?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
  unlocated?: unknown;
}

interface RawSocial {
  profiles?: unknown;
  annotations?: unknown;
  bottles?: unknown;
}

interface RawSocialSchema {
  schema?: unknown;
}

interface RawBottle {
  id?: unknown;
  author?: unknown;
  address?: unknown;
  message?: unknown;
  createdAt?: unknown;
}

const parseExtension = (raw: unknown): EpubExtension | null => {
  if (!isRecord(raw)) return null;
  const data = raw as RawExtension;
  if (data.schema !== EPUB_EXTENSION_SCHEMA) return null;
  if (typeof data.version !== 'string' || !data.version.trim()) return null;
  const major = Number.parseInt(data.version, 10);
  if (!Number.isFinite(major) || major < 1) return null;
  if (major > 1) return null;
  const filesRaw = isRecord(data.files) ? (data.files as RawExtensionFiles) : {};
  const files: EpubExtensionFiles = {};
  if (typeof filesRaw.social === 'string' && filesRaw.social.trim()) {
    files.social = filesRaw.social.trim();
  }
  if (typeof filesRaw.style === 'string' && filesRaw.style.trim()) {
    files.style = filesRaw.style.trim();
  }
  let variant: EpubExtensionVariant | undefined;
  if (isRecord(data.variant)) {
    const variantRaw = data.variant as RawExtensionVariant;
    if (typeof variantRaw.id === 'string') {
      variant = {
        id: variantRaw.id,
        hash: typeof variantRaw.hash === 'string' ? variantRaw.hash : '',
        label: typeof variantRaw.label === 'string' ? variantRaw.label : undefined,
      };
    }
  }
  return {
    schema: data.schema,
    version: data.version,
    variant,
    files,
  };
};

export function normalizeSocial(raw: unknown, bookHash = ''): EpubSocial {
  const data = (isRecord(raw) ? raw : {}) as RawSocial;
  const profiles: EpubProfile[] = [];
  const profileIds = new Set<string>();
  const rawProfiles = Array.isArray(data.profiles) ? data.profiles : [];
  for (const entry of rawProfiles) {
    if (!isRecord(entry)) continue;
    const item = entry as RawProfile;
    if (typeof item.id !== 'string' || !item.id.trim()) continue;
    const id = item.id.trim();
    if (profileIds.has(id)) continue;
    const nickname =
      typeof item.nickname === 'string' && item.nickname.trim() ? item.nickname.trim() : '匿名读者';
    const normalizedAvatar =
      typeof item.avatar === 'string' ? normalizeArchivePath(item.avatar, '') : null;
    const avatar = normalizedAvatar ?? undefined;
    profileIds.add(id);
    profiles.push({ id, nickname, avatar });
  }

  const annotations: EpubAnnotationMeta[] = [];
  const annotationIds = new Set<string>();
  const rawAnnotations = Array.isArray(data.annotations) ? data.annotations : [];
  let invalidAnnotations = 0;
  for (const entry of rawAnnotations) {
    if (!isRecord(entry)) {
      invalidAnnotations += 1;
      continue;
    }
    const item = entry as RawAnnotation;
    if (typeof item.id !== 'string' || !ANNOTATION_ID_RE.test(item.id)) {
      invalidAnnotations += 1;
      continue;
    }
    if (annotationIds.has(item.id)) {
      invalidAnnotations += 1;
      continue;
    }
    const meta: EpubAnnotationMeta = { id: item.id };
    if (typeof item.noteId === 'string' && item.noteId.trim()) meta.noteId = item.noteId.trim();
    if (typeof item.author === 'string' && item.author.trim()) meta.author = item.author.trim();
    if (typeof item.style === 'string' && HIGHLIGHT_STYLES.includes(item.style as HighlightStyle)) {
      meta.style = item.style as HighlightStyle;
    }
    if (
      typeof item.color === 'string' &&
      (PRESET_COLORS.includes(item.color) || HEX_COLOR_RE.test(item.color))
    ) {
      meta.color = item.color;
    }
    if (typeof item.note === 'string') meta.note = item.note;
    if (typeof item.createdAt === 'string' && item.createdAt.trim())
      meta.createdAt = item.createdAt;
    if (typeof item.updatedAt === 'string' && item.updatedAt.trim())
      meta.updatedAt = item.updatedAt;
    if (item.unlocated === true) meta.unlocated = true;
    annotationIds.add(item.id);
    annotations.push(meta);
  }

  const bottles: EpubBottle[] = [];
  const bottleIds = new Set<string>();
  const rawBottles = Array.isArray(data.bottles) ? data.bottles : [];
  let invalidBottles = 0;
  for (const entry of rawBottles) {
    if (!isRecord(entry)) {
      invalidBottles += 1;
      continue;
    }
    const item = entry as RawBottle;
    if (typeof item.id !== 'string' || !item.id.trim()) {
      invalidBottles += 1;
      continue;
    }
    if (bottleIds.has(item.id)) {
      invalidBottles += 1;
      continue;
    }
    if (typeof item.author !== 'string' || !profileIds.has(item.author)) {
      invalidBottles += 1;
      continue;
    }
    if (typeof item.message !== 'string' || !item.message.trim()) {
      invalidBottles += 1;
      continue;
    }
    if (typeof item.createdAt !== 'string' || !Number.isFinite(Date.parse(item.createdAt))) {
      invalidBottles += 1;
      continue;
    }
    bottleIds.add(item.id);
    bottles.push({
      id: item.id.trim(),
      author: item.author,
      address: typeof item.address === 'string' ? item.address.trim() : '',
      message: item.message,
      createdAt: item.createdAt,
    });
  }

  if (invalidAnnotations > 0 || invalidBottles > 0) {
    console.warn(
      `[epub-ext] skip social hash=${bookHash} reason=social.invalid_item annotations=${invalidAnnotations} bottles=${invalidBottles}`,
    );
  }
  return { profiles, annotations, bottles };
}

export async function loadExtension(
  bookDoc: BookDoc,
  bookHash: string,
): Promise<EpubExtension | null> {
  console.log(`[epub-ext] load start hash=${bookHash}`);
  const loaded = await findExtensionText(bookDoc);
  if (!loaded) {
    console.log(`[epub-ext] skip hash=${bookHash} reason=extension.missing`);
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(loaded.text);
  } catch (error) {
    console.warn(`[epub-ext] skip hash=${bookHash} reason=extension.invalid_json`, error);
    return null;
  }
  const extension = parseExtension(raw);
  if (!extension) {
    const rawVersion = isRecord(raw)
      ? (((raw as RawExtension).version as string | undefined) ?? '')
      : '';
    const major = Number.parseInt(rawVersion, 10);
    const reason =
      Number.isFinite(major) && major > 1
        ? 'extension.version_unsupported'
        : 'extension.invalid_json';
    console.warn(`[epub-ext] skip hash=${bookHash} reason=${reason} path=${loaded.path}`);
    return null;
  }
  if (extension.files.social) {
    const socialText = await loadExtensionResource(bookDoc, extension.files.social);
    if (socialText === null) {
      console.warn(`[epub-ext] skip hash=${bookHash} reason=social.missing`);
    } else {
      try {
        const parsed = JSON.parse(socialText);
        if (!isRecord(parsed) || (parsed as RawSocialSchema).schema !== EPUB_SOCIAL_SCHEMA) {
          console.warn(`[epub-ext] skip hash=${bookHash} reason=social.invalid_json`);
        } else {
          extension.social = normalizeSocial(parsed, bookHash);
        }
      } catch (error) {
        console.warn(`[epub-ext] skip hash=${bookHash} reason=social.invalid_json`, error);
      }
    }
  }
  console.log(
    `[epub-ext] load done hash=${bookHash} annotations=${extension.social?.annotations.length ?? 0} bottles=${extension.social?.bottles.length ?? 0}`,
  );
  return extension;
}

const findFirstTextNode = (el: Element): Text | null => {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    if (node.textContent && node.textContent.length > 0) return node as Text;
    node = walker.nextNode();
  }
  return null;
};

const findLastTextNode = (el: Element): Text | null => {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let node = walker.nextNode();
  while (node) {
    if (node.textContent && node.textContent.length > 0) last = node as Text;
    node = walker.nextNode();
  }
  return last;
};

interface ParsedAnnotationClasses {
  annotationId: string;
  style?: HighlightStyle;
  colorPreset?: string;
  customColorHash?: string;
}

export const parseAnnotationClasses = (classList: string): ParsedAnnotationClasses | null => {
  const classes = classList.split(/\s+/).filter(Boolean);
  let annotationId = '';
  let explicitStyle: HighlightStyle | undefined;
  let noteOnly = false;
  let colorPreset: string | undefined;
  let customColorHash: string | undefined;
  for (const cls of classes) {
    if (cls.startsWith('mbk-anno--id-')) {
      annotationId = cls.slice('mbk-anno--id-'.length);
    } else if (cls === 'mbk-anno--highlight') {
      explicitStyle = 'highlight';
    } else if (cls === 'mbk-anno--underline') {
      explicitStyle = 'underline';
    } else if (cls === 'mbk-anno--squiggly') {
      explicitStyle = 'squiggly';
    } else if (cls === 'mbk-anno--noteonly') {
      noteOnly = true;
    } else if (PRESET_COLORS.includes(cls.replace('mbk-anno--', ''))) {
      colorPreset = cls.replace('mbk-anno--', '');
    } else if (cls.startsWith('mbk-anno--c-')) {
      customColorHash = cls.slice('mbk-anno--c-'.length);
    }
  }
  if (!annotationId || !ANNOTATION_ID_RE.test(annotationId)) return null;
  const style = noteOnly && !explicitStyle ? undefined : (explicitStyle ?? 'highlight');
  return { annotationId, style, colorPreset, customColorHash };
};

const parseTime = (value?: string): number | null => {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
};

const resolveNoteColor = (
  parsed: ParsedAnnotationClasses,
  meta: EpubAnnotationMeta | undefined,
  annotationId: string,
): HighlightColor => {
  if (parsed.colorPreset) {
    if (meta?.color && meta.color !== parsed.colorPreset) {
      console.warn(
        `[epub-ext] class mismatch annotationId=${annotationId} color=${meta.color} classColor=${parsed.colorPreset}`,
      );
    }
    return parsed.colorPreset;
  }
  if (parsed.customColorHash) {
    if (meta?.color && HEX_COLOR_RE.test(meta.color)) return meta.color;
    if (meta?.color && PRESET_COLORS.includes(meta.color)) {
      console.warn(
        `[epub-ext] class mismatch annotationId=${annotationId} color=${meta.color} custom=1`,
      );
    }
    return 'yellow';
  }
  if (meta?.color && (PRESET_COLORS.includes(meta.color) || HEX_COLOR_RE.test(meta.color))) {
    return meta.color;
  }
  return 'yellow';
};

const getFallbackNoteContent = (
  doc: Document,
  annotationId: string,
): { note: string; nickname: string } => {
  const noteEl =
    doc.getElementById(`mbk-note-${annotationId}`) ??
    doc.querySelector(`.mbk-note[id="mbk-note-${annotationId}"]`);
  if (!noteEl) return { note: '', nickname: '' };
  const note = noteEl.querySelector('.mbk-note-text')?.textContent?.trim() ?? '';
  const meta = noteEl.querySelector('.mbk-note-meta')?.textContent?.trim() ?? '';
  const nickname = meta ? (meta.split('·')[0]?.trim() ?? '') : '';
  return { note, nickname };
};

export function mergeBooknotes(own: BookNote[], extensionNotes: BookNote[]): BookNote[] {
  if (extensionNotes.length === 0) return own;
  const extensionNoteIds = new Set<string>();
  for (const note of extensionNotes) {
    if (note.noteId) extensionNoteIds.add(note.noteId);
  }
  return [...own.filter((note) => !extensionNoteIds.has(note.id)), ...extensionNotes];
}

export function buildSectionNotes(
  doc: Document,
  sectionHref: string,
  social: EpubSocial | undefined,
  options: SectionNotesOptions,
): BookNote[] {
  const profileById =
    options.profileById ?? new Map((social?.profiles ?? []).map((p) => [p.id, p]));
  const annotationById =
    options.annotationById ?? new Map((social?.annotations ?? []).map((a) => [a.id, a]));
  const groups = new Map<string, Element[]>();
  const spans = Array.from(doc.querySelectorAll('span[class*="mbk-anno--id-"]'));
  for (const span of spans) {
    const parsed = parseAnnotationClasses(span.getAttribute('class') ?? '');
    if (!parsed) continue;
    const list = groups.get(parsed.annotationId);
    if (list) list.push(span);
    else groups.set(parsed.annotationId, [span]);
  }

  const now = Date.now();
  const notes: BookNote[] = [];
  let skipped = 0;
  for (const [annotationId, fragments] of groups) {
    const first = fragments[0];
    const last = fragments[fragments.length - 1];
    if (!first || !last) {
      skipped += 1;
      continue;
    }
    const parsed = parseAnnotationClasses(first.getAttribute('class') ?? '');
    if (!parsed) {
      skipped += 1;
      continue;
    }
    const meta = annotationById.get(annotationId);
    if (meta?.unlocated) {
      skipped += 1;
      continue;
    }
    const firstText = findFirstTextNode(first);
    const lastText = findLastTextNode(last);
    if (!firstText || !lastText) {
      skipped += 1;
      console.warn(`[epub-ext] skip fragment annotationId=${annotationId} href=${sectionHref}`);
      continue;
    }
    let cfi: string | null | undefined;
    let text = '';
    try {
      const range = doc.createRange();
      range.setStart(firstText, 0);
      range.setEnd(lastText, lastText.data.length);
      cfi = options.getCfi(range);
      text = range.toString();
    } catch (error) {
      console.warn(`[epub-ext] cfi failed annotationId=${annotationId} href=${sectionHref}`, error);
      skipped += 1;
      continue;
    }
    if (!cfi) {
      console.warn(`[epub-ext] cfi failed annotationId=${annotationId} href=${sectionHref}`);
      skipped += 1;
      continue;
    }
    const fallback = getFallbackNoteContent(doc, annotationId);
    const metaNote = typeof meta?.note === 'string' ? meta.note.trim() : '';
    const note = metaNote ? (meta?.note ?? '') : fallback.note;
    const color = resolveNoteColor(parsed, meta, annotationId);
    const profile = meta?.author ? profileById.get(meta.author) : undefined;
    const avatarPath = profile?.avatar;
    const avatarUrl = avatarPath ? (options.resolveAvatar?.(avatarPath) ?? '') : '';
    const fallbackNickname = fallback.nickname;
    const hasAuthor = !!profile || !!fallbackNickname || !!meta?.author;
    const author = hasAuthor
      ? {
          nickname: profile?.nickname || fallbackNickname || '匿名读者',
          avatar: avatarUrl,
        }
      : undefined;
    const createdAt = parseTime(meta?.createdAt) ?? now;
    const updatedAt = parseTime(meta?.updatedAt) ?? createdAt;
    const item: BookNote = {
      id: `ext-${annotationId}`,
      type: 'annotation',
      cfi,
      text,
      style: parsed.style,
      color,
      note,
      createdAt,
      updatedAt,
      origin: 'extension',
      sourceKey: annotationId,
      userId: `extension:${meta?.author ?? ''}`,
    };
    if (meta?.noteId) item.noteId = meta.noteId;
    if (author) item.author = author;
    notes.push(item);
  }
  console.log(`[epub-ext] section=${sectionHref} notes=${notes.length} skipped=${skipped}`);
  return notes;
}
