import { Metadata } from 'next';
import { Suspense } from 'react';
import { PublishRecordsComponent } from '@gitroom/frontend/components/publish-records/publish-records.component';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Publish records',
  description:
    'Durable publish retry identity and authoritative schedule times',
};

export default function PublishRecordsPage() {
  return (
    <Suspense
      fallback={
        <main className="p-[24px] text-textItemBlur">
          Loading publish records…
        </main>
      }
    >
      <PublishRecordsComponent />
    </Suspense>
  );
}
