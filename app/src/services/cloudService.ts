import { AppService, FileSystem, DeleteAction } from '@/types/system';
import { Book } from '@/types/book';
import {
  getDir,
  getLocalBookFilename,
  getRemoteBookFilename,
  getCoverFilename,
} from '@/utils/book';
import { ClosableFile } from '@/utils/file';
import { ProgressHandler } from '@/utils/transfer';
import { isBookFileContentSource, resolveBookContentSource } from './bookContent';
import { EXTS, sniffBinaryBookFormat } from '@/libs/document';
import { isTauriAppPlatform } from '@/services/environment';
import { getCloudBookId, getMyBooksId } from '@/utils/bookConverter';
import {
  uploadBookToMyBooks,
  uploadMyBooksFilesNative,
  isNativeFsPath,
  deleteBookFromMyBooks,
} from '@/services/mybooksService';
import { buildMyBooksCookieHeaders } from '@/services/mybooks/cookieHeaders';

export async function deleteBook(
  fs: FileSystem,
  book: Book,
  deleteAction: DeleteAction,
): Promise<void> {
  // Admin-only deletion from the MyBooks server catalog (e.g. deleting a book
  // while browsing the cloud shelf) — distinct from 'cloud', which only clears
  // local upload bookkeeping for a book the current user uploaded themselves.
  if (deleteAction === 'remote') {
    const id = book.bookId ?? getCloudBookId(book.hash);
    if (id == null) {
      throw new Error('Missing MyBooks book id');
    }
    await deleteBookFromMyBooks(id);
    book.deletedAt = Date.now();
    return;
  }
  if (deleteAction === 'local' || deleteAction === 'both' || deleteAction === 'purge') {
    const source = await resolveBookContentSource(fs, book);
    // Only remove files Readest itself created. A 'managed' source lives under
    // our Books/<hash>/ dir (a copy we made on import), so it is ours to delete.
    // An 'external' source is the user's own file at a user-controlled location
    // (book.filePath, base 'None') — e.g. a "Read books in place" import or a
    // transiently-opened file. Deleting a book from Readest must NEVER remove
    // that source file; doing so silently destroyed users' originals.
    if (source.kind === 'managed' && deleteAction !== 'purge') {
      // Purge wipes the whole directory below, so skip the per-file removal.
      if (await fs.exists(source.path, source.base)) {
        await fs.removeFile(source.path, source.base);
      }
    }

    // Purge erases the entire app-generated Books/<hash>/ directory — the
    // managed book file, cover.png, and (the reason for issue #4615)
    // config.json (reading progress, notes, bookmarks) + nav.json that the
    // other delete actions leave behind. In-place books keep their external
    // source file untouched; this only clears Readest's own sidecar dir.
    if (deleteAction === 'purge') {
      const dir = getDir(book);
      if (await fs.exists(dir, 'Books')) {
        await fs.removeDir(dir, 'Books', true);
      }
      // The per-book TTS audio cache lives under Cache (kept out of Books/
      // so backups and sync never pick it up); purge erases every trace of
      // the book, so drop it too. Non-purge deletes leave it: like
      // config.json, a re-downloaded book resumes with a warm audio cache.
      const ttsCacheDir = `tts-cache/${book.hash}`;
      if (await fs.exists(ttsCacheDir, 'Cache')) {
        await fs.removeDir(ttsCacheDir, 'Cache', true);
      }
    }

    if (deleteAction === 'both' && (await fs.exists(getCoverFilename(book), 'Books'))) {
      await fs.removeFile(getCoverFilename(book), 'Books');
    }
    if (deleteAction === 'local' || deleteAction === 'purge') {
      // Mirror 'local': mark not-downloaded but leave the tombstone (deletedAt)
      // to the caller. The page's handleBookDelete sets deletedAt and queues the
      // cloud deletion for purge, exactly as it does for the 'both' action.
      book.downloadedAt = null;
    } else {
      book.deletedAt = Date.now();
      book.downloadedAt = null;
      book.coverDownloadedAt = null;
    }
  }
  // MyReader has no remote-delete API yet (see mybooksService.ts) — clear the
  // local upload bookkeeping so the UI stops treating the book as backed up.
  if ((deleteAction === 'cloud' || deleteAction === 'both') && book.uploadedAt) {
    book.uploadedAt = null;
  }
}

export async function uploadBook(
  fs: FileSystem,
  book: Book,
  onProgress?: ProgressHandler,
  resolveNativePath?: (book: Book) => Promise<string | null>,
): Promise<number> {
  let bookSource = await resolveBookContentSource(fs, book);
  if (bookSource.kind === 'url') {
    const fileobj = await fs.openFile(bookSource.path, bookSource.base);
    await fs.writeFile(getLocalBookFilename(book), 'Books', await fileobj.arrayBuffer());
    const f = fileobj as ClosableFile;
    if (f && f.close) {
      await f.close();
    }
    bookSource = { kind: 'managed', path: getLocalBookFilename(book), base: 'Books' };
  }

  if (!isBookFileContentSource(bookSource)) {
    throw new Error('Book file not uploaded');
  }

  // On Tauri, stream the file from disk in Rust so a large PDF never enters the
  // webview's memory (the in-memory FormData path is what failed on big files).
  const nativePath = isTauriAppPlatform() ? await resolveNativePath?.(book) : null;
  let bookId: number;
  if (nativePath && isNativeFsPath(nativePath)) {
    const rsp = await uploadMyBooksFilesNative<unknown>(
      '/book/upload',
      [{ field: 'ebook', filePath: nativePath, fileName: getRemoteBookFilename(book) }],
      [],
      ({ progress, total }) => onProgress?.({ progress, total, transferSpeed: 0 }),
    );
    bookId = rsp.book_id ?? 0;
  } else {
    const file = await fs.openFile(bookSource.path, bookSource.base);
    const arrayBuffer = await file.arrayBuffer();
    const f = file as ClosableFile;
    if (f && f.close) {
      await f.close();
    }

    onProgress?.({ progress: 0, total: arrayBuffer.byteLength, transferSpeed: 0 });
    bookId = await uploadBookToMyBooks(new Blob([arrayBuffer]), getRemoteBookFilename(book));
    onProgress?.({
      progress: arrayBuffer.byteLength,
      total: arrayBuffer.byteLength,
      transferSpeed: 0,
    });
  }

  book.deletedAt = null;
  book.updatedAt = Date.now();
  book.uploadedAt = Date.now();
  book.downloadedAt = Date.now();
  book.coverDownloadedAt = Date.now();
  // The book now lives on the MyBooks server, so treat it the same as a
  // book that was downloaded from the cloud rather than a local-only one.
  book.storageType = 'cloud';
  book.bookId = bookId;
  return bookId;
}

/**
 * Streams `url` straight to `dst` instead of buffering the whole response
 * through the webview fetch + JS memory.
 *
 * On Tauri this routes through the native Rust downloader (`download_file`,
 * already used for OPDS and gloss-pack downloads) which writes each chunk
 * directly to disk and only sends small progress updates over the IPC
 * channel. Going through the webview's `fetch` polyfill instead (as this
 * used to) shuttles every chunk through IPC as a JSON array of bytes, and
 * `webDownload()` then re-copies the whole thing through a chunk array +
 * Blob + arrayBuffer — for a ~76MB book that easily blew past Android's
 * ~256MB heap growth limit with a single 264MB allocation and crashed with
 * an OOM during the auto "reading books" sync.
 *
 * The native downloader's reqwest client doesn't share the webview's cookie
 * jar, though, so the MyBooks session cookie has to be passed explicitly as
 * a header — the same trick `tauriCookieStore.ts` already uses for the
 * WebSocket sync channel, which has the identical problem.
 */
export async function downloadMyBooksUrl(
  appService: AppService,
  url: string,
  dst: string,
  onProgress?: ProgressHandler,
): Promise<void> {
  const { downloadFile } = await import('@/libs/storage');
  if (isTauriAppPlatform()) {
    // The native downloader's reqwest client shares no cookie jar with the
    // webview or plugin-http, so the session cookie (and, with the NAS relay
    // enabled, the relay cookie + browser UA) must always be passed explicitly.
    const headers = buildMyBooksCookieHeaders(url, { alwaysSession: true });
    await downloadFile({
      appService,
      dst,
      url,
      headers: Object.keys(headers).length ? headers : undefined,
      onProgress,
    });
  } else {
    await downloadFile({ appService, dst, url, credentials: 'include', onProgress });
  }
}

const COVER_DOWNLOAD_MAX_RETRIES = 3;
const COVER_DOWNLOAD_RETRY_DELAY_MS = 300;

async function downloadMyBooksUrlWithRetry(
  appService: AppService,
  url: string,
  dst: string,
): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadMyBooksUrl(appService, url, dst);
    } catch (error) {
      if (attempt > COVER_DOWNLOAD_MAX_RETRIES) throw error;
      await new Promise((r) => setTimeout(r, COVER_DOWNLOAD_RETRY_DELAY_MS * attempt));
    }
  }
}

export async function downloadMyBooksBook(
  appService: AppService,
  fs: FileSystem,
  localBooksDir: string,
  book: Book,
  onProgress?: ProgressHandler,
): Promise<void> {
  // Extract MyReader book ID from hash (format: 'cloud-<id>' or 'cloud-<id>-<format>')
  const bookId = String(getMyBooksId(book));
  const host = typeof window !== 'undefined' ? localStorage.getItem('mybooks_host') : null;

  console.log('MyReader host:', host);

  if (!host) {
    throw new Error('MyReader host not configured');
  }
  const normalizedHost = host.endsWith('/') ? host.slice(0, -1) : host;

  // 只能下载与 book.format 匹配的那一项：没有匹配项时按 format 拼接默认下载路径。
  // 回退到 files[0] 会把 DOCX 当成 PDF 存成 cloud-<id>-pdf.pdf（MyBooks 的 PDF
  // 转换尚未完成时即如此），之后阅读器反复打开这份坏文件必然失败。
  let downloadUrl = '';
  const matchedFile = book.files?.find((f) => f.format === book.format);
  if (matchedFile?.href) {
    const fileHref = matchedFile.href;
    const path = fileHref.startsWith('/') ? fileHref : `/${fileHref}`;
    downloadUrl = `${normalizedHost}${path}`;
  } else {
    const ext = EXTS[book.format] || book.format.toLowerCase();
    downloadUrl = `${normalizedHost}/api/book/${bookId}.${ext}`;
  }
  console.log(
    '[downloadMyBooksBook] matchedFile:',
    matchedFile,
    'resolved downloadUrl:',
    downloadUrl,
  );

  // Web 平台下使用本地代理解决 CORS 跨域问题
  if (!isTauriAppPlatform()) {
    downloadUrl = `/api/mybooks/download?url=${encodeURIComponent(downloadUrl)}`;
  }

  if (!(await fs.exists(getDir(book), 'Books'))) {
    console.log('Create the dir:', getDir(book));
    await fs.createDir(getDir(book), 'Books');
  }

  let lfp = getLocalBookFilename(book);
  let dst = `${localBooksDir}/${lfp}`;
  console.log(`Downloading MyReader book from: ${downloadUrl} to ${dst}`);

  if (book.format === 'TXT') {
    // DocumentLoader has no TXT parser (it only sniffs EPUB/PDF/MOBI/FB2 by magic bytes),
    // so local TXT imports are converted to EPUB before being persisted (see importBook in
    // bookService.ts). Cloud TXT downloads must go through the same conversion, otherwise
    // DocumentLoader.open() returns a null bookDoc when the reader tries to open the file.
    // This still needs the full bytes in JS memory (unlike downloadMyBooksUrl below), but
    // TXT sources are plain text and small next to an EPUB with embedded images/fonts, so
    // the memory tradeoff is fine here.
    const { webDownload } = await import('@/utils/transfer');
    // `webDownload` uses `tauriFetch` on Tauri, same as `BookCover.tsx`'s
    // cover fetch — its cookie jar never sees cookies captured from the NAS
    // login webview, so they have to be attached explicitly here too. Must
    // merge in the MyBooks session cookie (not just the NAS relay cookie),
    // otherwise the request clears the NAS gateway but MyBooks itself sees no
    // session and serves its homepage HTML, which then gets silently
    // "converted" into a garbage EPUB below.
    const headers = isTauriAppPlatform()
      ? buildMyBooksCookieHeaders(downloadUrl, { alwaysSession: true })
      : undefined;
    const { blob } = await webDownload(
      downloadUrl,
      onProgress,
      headers && Object.keys(headers).length ? headers : undefined,
      'include',
    );
    const bookArrayBuffer = await blob.arrayBuffer();
    const probeFile = new File([bookArrayBuffer], `${book.sourceTitle || book.title}.txt`);
    const sniffedFormat = await sniffBinaryBookFormat(probeFile);
    let bytesToWrite: ArrayBuffer;
    if (sniffedFormat) {
      // The catalog said TXT, but the bytes are actually a binary ebook (e.g. the
      // server mislabeled an EPUB). Running these through TxtToEpubConverter would
      // decode the archive bytes as text and corrupt them, so persist them as-is
      // under their real format instead.
      book.format = sniffedFormat;
      book.sourceFormat = undefined;
      bytesToWrite = bookArrayBuffer;
    } else {
      const { TxtToEpubConverter } = await import('@/utils/txt');
      const { file: epubFile } = await new TxtToEpubConverter().convert({ file: probeFile });
      book.format = 'EPUB';
      bytesToWrite = await epubFile.arrayBuffer();
    }
    // The on-disk filename must reflect the corrected format, not the
    // catalog's stale 'TXT' -- otherwise the reader later re-detects the
    // file as TXT by its extension and re-runs the (now destructive)
    // TXT->EPUB conversion on already-binary bytes.
    lfp = getLocalBookFilename(book);
    dst = `${localBooksDir}/${lfp}`;
    await appService.writeFile(dst, 'None', bytesToWrite);
  } else {
    await downloadMyBooksUrl(appService, downloadUrl, dst, onProgress);
  }

  const bookDownloaded = await fs.exists(lfp, 'Books');
  if (bookDownloaded) {
    book.downloadedAt = Date.now();
    book.deletedAt = null;
  } else {
    throw new Error('Failed to download file');
  }

  // Download cover image
  const coverUrl = book.originCoverUrl;
  if (coverUrl) {
    console.log(`Downloading MyReader book cover from: ${coverUrl}`);
    try {
      const coverDownloadUrl = isTauriAppPlatform()
        ? coverUrl
        : `/api/mybooks/download?url=${encodeURIComponent(coverUrl)}`;
      const coverLfp = getCoverFilename(book);
      const coverDst = `${localBooksDir}/${coverLfp}`;
      await downloadMyBooksUrlWithRetry(appService, coverDownloadUrl, coverDst);

      const coverDownloaded = await fs.exists(coverLfp, 'Books');
      if (coverDownloaded) {
        book.coverDownloadedAt = Date.now();
        // Repoint coverImageUrl at the just-downloaded local copy — left as
        // the remote host URL, an <img>/fetch reader/TTS UI renders directly
        // fails without network access (or CORS-blocked cross-origin fetches
        // like fetchImageAsBase64's media-session artwork), even though the
        // cover is now sitting on disk right next to the book file.
        book.coverImageUrl = await appService.generateCoverImageUrl(book);
        console.log('Cover downloaded successfully');
      }
    } catch (error) {
      console.log('Failed to download cover image:', error);
      // Don't throw error if cover download fails - book can still be read without cover
    }
  }
}

export async function downloadBook(
  appService: AppService,
  fs: FileSystem,
  localBooksDir: string,
  book: Book,
  _onlyCover: boolean = false,
  _redownload: boolean = false,
  onProgress?: ProgressHandler,
): Promise<void> {
  // Cloud books are always downloaded from the MyBooks server.
  return downloadMyBooksBook(appService, fs, localBooksDir, book, onProgress);
}
