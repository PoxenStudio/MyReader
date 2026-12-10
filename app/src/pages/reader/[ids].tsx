import type { GetStaticPaths, GetStaticProps } from 'next';
import { useRouter } from 'next/router';
import { AuthProvider } from '@/context/AuthContext';
import { EnvProvider } from '@/context/EnvContext';
import { CSPostHogProvider } from '@/context/PHContext';
import Reader from '@/app/reader/components/Reader';
import { ReaderAccessGuard } from '@/app/reader/components/ReaderAccessGuard';

// Static export (MyBooks-desktop) has no rewrites and no server to resolve a
// dynamic `/reader/<ids>` path at request time. The app always navigates with
// `/reader?ids=` when NEXT_PUBLIC_STATIC_EMBED is set (see utils/nav.ts), so
// this page is intentionally not emitted; the Python static server also
// redirects any `/reader/<ids>` bookmarked from elsewhere to the query form.
export const getStaticPaths: GetStaticPaths = async () => ({
  paths: [],
  fallback: false,
});

export const getStaticProps: GetStaticProps = async () => ({ props: {} });

export default function Page() {
  const router = useRouter();
  const ids = router.query['ids'] as string;
  return (
    <CSPostHogProvider>
      <EnvProvider>
        <AuthProvider>
          <ReaderAccessGuard>
            <Reader ids={ids} />
          </ReaderAccessGuard>
        </AuthProvider>
      </EnvProvider>
    </CSPostHogProvider>
  );
}
