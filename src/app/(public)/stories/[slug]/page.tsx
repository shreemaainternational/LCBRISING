import type { Metadata } from 'next';
import Link from 'next/link';
import Image from 'next/image';
import { canOptimizeImage } from '@/lib/image-hosts';
import { notFound, redirect, unstable_rethrow } from 'next/navigation';
import { ArrowLeft, MapPin, Quote, ExternalLink, Megaphone } from 'lucide-react';
import { createClient } from '@/lib/supabase/server';
import { isSupabaseConfigured, env } from '@/lib/env';
import { renderMarkdown } from '@/lib/markdown';
import { ReadingProgress } from '@/components/site/ReadingProgress';
import { ShareBar } from '@/components/site/ShareBar';

export const revalidate = 300;

type Story = {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  beneficiary_name: string | null;
  beneficiary_age: number | null;
  location: string | null;
  hero_image: string | null;
  before_image: string | null;
  after_image: string | null;
  body: string | null;
  impact_quote: string | null;
  impact_metric: string | null;
  tags: string[] | null;
  published_at: string | null;
  external_source?: string | null;
  source_url?: string | null;
  activity_id?: string | null;
  campaign_id?: string | null;
};

type RelatedActivity = { id: string; title: string };
type RelatedCampaign = { slug: string; title: string };

const BASE_COLUMNS =
  'id, slug, title, subtitle, beneficiary_name, beneficiary_age, location, hero_image, before_image, after_image, body, impact_quote, impact_metric, tags, published_at';

async function getStory(slug: string): Promise<Story | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const supabase = await createClient();
    const query = (columns: string) =>
      supabase
        .from('stories')
        .select(columns)
        .eq('slug', slug)
        .eq('is_published', true)
        .is('deleted_at', null)
        .maybeSingle();
    let { data, error } = await query(
      `${BASE_COLUMNS}, external_source, source_url, activity_id, campaign_id`,
    );
    if (error) {
      // Pre-0082/0089 schema: provenance / relationship columns not applied yet.
      ({ data, error } = await query(BASE_COLUMNS));
      if (error) console.error('[stories/slug] query failed:', error.message);
    }
    return (data ?? null) as unknown as Story | null;
  } catch (err) {
    unstable_rethrow(err);
    console.error('[stories/slug] load failed:', err);
    return null;
  }
}

async function getRelatedActivity(id: string | null | undefined): Promise<RelatedActivity | null> {
  if (!id || !isSupabaseConfigured()) return null;
  try {
    const supabase = await createClient();
    const { data } = await supabase.from('activities').select('id, title').eq('id', id).maybeSingle();
    return (data ?? null) as RelatedActivity | null;
  } catch {
    return null;
  }
}

async function getRelatedCampaign(id: string | null | undefined): Promise<RelatedCampaign | null> {
  if (!id || !isSupabaseConfigured()) return null;
  try {
    const supabase = await createClient();
    const { data } = await supabase
      .from('campaigns')
      .select('slug, title')
      .eq('id', id)
      .eq('is_active', true)
      .maybeSingle();
    return (data ?? null) as RelatedCampaign | null;
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const s = await getStory(slug);
  if (!s) return { title: 'Story not found' };
  const url = `${env.NEXT_PUBLIC_SITE_URL}/stories/${s.slug}`;
  return {
    title: s.title,
    description: s.subtitle ?? undefined,
    alternates: { canonical: url },
    openGraph: {
      title: s.title,
      description: s.subtitle ?? undefined,
      type: 'article',
      url,
      images: s.hero_image ? [{ url: s.hero_image }] : undefined,
    },
  };
}

export default async function StoryDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const story = await getStory(slug);
  if (!story) notFound();
  // Imported Lion Stories are link-outs — send readers to the original.
  if (story.external_source && story.source_url) redirect(story.source_url);
  const canonical = `${env.NEXT_PUBLIC_SITE_URL}/stories/${story.slug}`;
  const body = story.body ? renderMarkdown(story.body) : '';
  const [relatedActivity, relatedCampaign] = await Promise.all([
    getRelatedActivity(story.activity_id),
    getRelatedCampaign(story.campaign_id),
  ]);

  return (
    <>
      <ReadingProgress />

      <header className="relative isolate text-white overflow-hidden">
        <div className="absolute inset-0 -z-10">
          {story.hero_image ? (
            <Image
              src={story.hero_image}
              unoptimized={!canOptimizeImage(story.hero_image)}
              alt=""
              aria-hidden
              fill
              priority
              sizes="100vw"
              className="object-cover"
            />
          ) : (
            <div className="w-full h-full bg-gradient-to-br from-navy-900 to-navy-700" />
          )}
          <div className="absolute inset-0 bg-gradient-to-b from-navy-900/40 via-navy-900/60 to-navy-900/95" />
        </div>

        <div className="container-page pt-24 pb-16 md:pt-32 md:pb-24 max-w-4xl">
          <Link
            href="/stories"
            className="inline-flex items-center gap-2 text-sm text-white/80 hover:text-white mb-6"
          >
            <ArrowLeft size={14} /> Back to stories
          </Link>

          <h1 className="text-3xl md:text-5xl lg:text-6xl font-bold leading-tight drop-shadow-lg">
            {story.title}
          </h1>
          {story.subtitle && (
            <p className="mt-5 text-lg md:text-xl text-white/90 leading-relaxed drop-shadow">
              {story.subtitle}
            </p>
          )}

          <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-white/80">
            {story.beneficiary_name && (
              <span>
                <span className="text-white/60 uppercase tracking-wider text-xs mr-2">Spotlight</span>
                {story.beneficiary_name}
                {story.beneficiary_age ? `, ${story.beneficiary_age}` : ''}
              </span>
            )}
            {story.location && (
              <span className="inline-flex items-center gap-1.5">
                <MapPin size={14} aria-hidden /> {story.location}
              </span>
            )}
          </div>
        </div>
      </header>

      <article className="bg-white">
        <div className="container-page py-12 md:py-16 max-w-3xl">
          {story.impact_quote && (
            <figure className="my-2 mb-10 relative rounded-2xl bg-gradient-to-br from-navy-900 to-navy-700 text-white p-8 md:p-10">
              <Quote size={42} aria-hidden className="absolute -top-4 -left-2 text-brand-400" />
              <blockquote className="text-xl md:text-2xl font-medium leading-snug">
                {story.impact_quote}
              </blockquote>
            </figure>
          )}

          {(story.before_image || story.after_image) && (
            <div className="grid grid-cols-2 gap-3 my-8">
              {[
                { label: 'Before', src: story.before_image },
                { label: 'After', src: story.after_image },
              ]
                .filter((x) => x.src)
                .map((x) => (
                  <figure key={x.label} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={x.src as string} alt={x.label} className="w-full rounded-xl" />
                    <figcaption className="absolute top-3 left-3 bg-white/95 text-navy-900 text-xs font-bold uppercase tracking-wider px-3 py-1 rounded-full">
                      {x.label}
                    </figcaption>
                  </figure>
                ))}
            </div>
          )}

          {body ? (
            <div
              className="prose-like text-[17px] leading-relaxed"
              dangerouslySetInnerHTML={{ __html: body }}
            />
          ) : (
            <p className="text-gray-500 italic">More from this story is coming soon.</p>
          )}

          {story.impact_metric && (
            <div className="mt-10 rounded-2xl bg-brand-50 border border-brand-200 p-6 text-center">
              <p className="text-xs uppercase tracking-wider text-brand-700 font-semibold">
                Programme Impact
              </p>
              <p className="mt-2 text-2xl font-bold text-navy-900">{story.impact_metric}</p>
            </div>
          )}

          {(relatedActivity || relatedCampaign) && (
            <div className="mt-10 grid sm:grid-cols-2 gap-4">
              {relatedActivity && (
                <Link
                  href={`/activities/report/${relatedActivity.id}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 p-5 hover:border-brand-400 hover:shadow-sm transition-all"
                >
                  <div>
                    <p className="text-xs uppercase tracking-wider text-gray-500 font-semibold">
                      Related Service Activity
                    </p>
                    <p className="mt-1 font-semibold text-navy-800">{relatedActivity.title}</p>
                  </div>
                  <ExternalLink size={16} className="text-brand-600 flex-shrink-0" aria-hidden />
                </Link>
              )}
              {relatedCampaign && (
                <Link
                  href={`/campaigns/${relatedCampaign.slug}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 p-5 hover:border-brand-400 hover:shadow-sm transition-all"
                >
                  <div>
                    <p className="text-xs uppercase tracking-wider text-gray-500 font-semibold">
                      Related Campaign
                    </p>
                    <p className="mt-1 font-semibold text-navy-800">{relatedCampaign.title}</p>
                  </div>
                  <Megaphone size={16} className="text-brand-600 flex-shrink-0" aria-hidden />
                </Link>
              )}
            </div>
          )}

          <div className="mt-10 pt-6 border-t border-gray-200 flex flex-wrap items-center justify-between gap-4">
            <ShareBar url={canonical} title={story.title} />
            <Link href="/donate" className="btn-gold inline-flex h-11 px-6 rounded-md items-center">
              Support this work
            </Link>
          </div>
        </div>
      </article>
    </>
  );
}
