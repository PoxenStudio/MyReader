import type { GetStaticPaths, GetStaticProps } from 'next';
import { useRouter } from 'next/router';
import { AuthProvider } from '@/context/AuthContext';
import { EnvProvider } from '@/context/EnvContext';
import { CSPostHogProvider } from '@/context/PHContext';
import Reader from '@/app/reader/components/Reader';
import { ReaderAccessGuard } from '@/app/reader/components/ReaderAccessGuard';

// Static export has no rewrites, so `/reader/<ids>` is not emitted; navigation
// and the static host use `/reader?ids=` (see utils/nav.ts).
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
