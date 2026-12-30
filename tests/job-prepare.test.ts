import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
// prepareJob runs every createJob check without storing a job; createJob keeps storing.
const fakes = globalThis as typeof globalThis & { prepFakes: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const virtual: Record<string, string> = {
  server: `export const meta=()=>Promise.resolve(globalThis.prepFakes.meta); export const connection=async()=>({cooldown:0});`,
  media: `export const download=()=>{throw new Error('unexpected download')}; export const uploadMeta=()=>{throw new Error('unexpected upload')};`,
  'media/storage': `export const mediaStore=()=>Promise.resolve({head:async()=>({size:1})});`,
  repositories: `export const repositories=()=>Promise.resolve({jobs:globalThis.prepFakes.jobs});`,
  'recovery-source': `export const recoverySource=()=>Promise.reject(new Error('unused'));`,
  'meta-core': `export class MetaError extends Error {}; export const newStory=()=>({}); export const account=x=>x; export const id=x=>x; export const allPages=()=>[]; export const driveUrl=()=>{};`,
};
const result = await build({entryPoints:{create:'lib/job-create.ts',run:'lib/job-runner.ts'}, outdir:'test-bundle', bundle:true, write:false, platform:'node', format:'esm', plugins:[{name:'fake-boundaries',setup(plugin){
  plugin.onResolve({filter:/^@\/lib\/media\/storage$/},()=>({path:'media/storage',namespace:'fake'}));
  plugin.onResolve({filter:/^@\/lib\/(server|repositories|meta-core|recovery-source|media)$/}, args=>({path:args.path.slice(6),namespace:'fake'}));
  plugin.onResolve({filter:/^\.\/meta-core$/},()=>({path:'meta-core',namespace:'fake'}));
  plugin.onLoad({filter:/.*/,namespace:'fake'},args=>({contents:virtual[args.path],loader:'js'}));
}}]});
const load = (name: string) => import(`data:text/javascript;base64,${Buffer.from(result.outputFiles.find((file) => file.path.endsWith('/' + name + '.js'))!.contents).toString('base64')}`);
const mod = await load('create');
const runner = await load('run');

const creative = {id:'9',account_id:'act_1',object_story_spec:{page_id:'3',link_data:{link:'https://wa.me/5491100000000',message:'Hola',name:'Plan',call_to_action:{type:'WHATSAPP_MESSAGE',value:{app_destination:'WHATSAPP'}}}}};
const adset = {id:'2',account_id:'act_1',campaign_id:'1',status:'PAUSED',destination_type:'WHATSAPP',promoted_object:{page_id:'3',whatsapp_phone_number:'5491100000000'}};
const ad = (cta: string) => ({kind:'ad',account:'act_1',adset:'2',name:'story_ad',source:'existing',creative:'9',model:'9',page:'3',message:'Hola',title:'Plan',link:'https://wa.me/5491100000000',cta});
function setup() {
  const stored: unknown[] = [];
  fakes.prepFakes = {
    meta: async (path: string) => (path === '2' ? adset : creative),
    jobs: { create: async (row: {id:string;status:string;state:string}) => { stored.push(row); return { kind: 'created', job: row }; } },
  };
  return stored;
}

test('prepareJob validates and returns the payload and state without storing a job', async () => {
  const stored = setup();
  const prepared = await mod.prepareJob('alice', ad('WHATSAPP_MESSAGE'));
  assert.equal(prepared.payload.kind, 'ad');
  assert.equal(prepared.payload.adset, '2');
  assert.equal(prepared.status, 'ready');
  assert.deepEqual(prepared.state, { stage: 'ad', destination: 'WHATSAPP', creativeId: '9' });
  assert.deepEqual(stored, []);
});

test('createJob still stores the job prepareJob validated', async () => {
  const stored = setup();
  const job = await mod.createJob('alice', ad('WHATSAPP_MESSAGE'));
  assert.equal(stored.length, 1);
  assert.equal(job.status, 'ready');
  assert.deepEqual(job.state, { stage: 'ad', destination: 'WHATSAPP', creativeId: '9' });
});

test('prepareJob and createJob reject a run-plan the same way and store nothing', async () => {
  const stored = setup();
  await assert.rejects(mod.prepareJob('alice', { kind: 'run-plan', account: 'act_1' }));
  await assert.rejects(mod.createJob('alice', { kind: 'run-plan', account: 'act_1' }));
  assert.deepEqual(stored, []);
});

test('prepareJob returns exactly what createJob stores', async () => {
  const stored = setup() as { payload: string; state: string; status: string }[];
  const prepared = await mod.prepareJob('alice', ad('WHATSAPP_MESSAGE'));
  await mod.createJob('alice', ad('WHATSAPP_MESSAGE'));
  assert.equal(stored[0].payload, JSON.stringify(prepared.payload));
  assert.equal(stored[0].state, JSON.stringify(prepared.state));
  assert.equal(stored[0].status, prepared.status);
});

test('prepareJob and createJob reject with the same message', async () => {
  const stored = setup();
  const bad = { ...ad('WHATSAPP_MESSAGE'), creative: undefined };
  await assert.rejects(mod.prepareJob('alice', bad), /^Error: Seleccioná un creativo existente\.$/);
  await assert.rejects(mod.createJob('alice', bad), /^Error: Seleccioná un creativo existente\.$/);
  assert.deepEqual(stored, []);
});

test('Instagram planning reads ownership and execution references the original without uploading', async () => {
  const stored = setup();
  const calls: unknown[][] = [];
  const input = {
    kind: 'ad', account: 'act_1', adset: '2', name: 'Reel', source: 'instagram-post',
    page: '3', instagram: '4', instagramMedia: '5', cta: 'SHOP_NOW', link: 'https://shop.example/',
  };
  const metaReads: Record<string, unknown> = {
    '2': { ...adset, destination_type: 'WEBSITE' },
    '3': { instagram_business_account: { id: '4' } },
    '5': { id: '5', owner: { id: '4' } },
    '6': { source_instagram_media_id: '5' },
    '7': { status: 'PAUSED' },
  };
  fakes.prepFakes.meta = async (path: string, params: unknown, method?: string) => {
    calls.push([path, params, method]);
    if (path === 'act_1/adcreatives' && method === 'POST') return { id: '6' };
    if (path === 'act_1/ads' && method === 'POST') return { id: '7' };
    assert.equal(method, undefined);
    assert.ok(metaReads[path]);
    return metaReads[path];
  };
  const prepared = await mod.prepareJob('alice', input);
  assert.equal(prepared.state.stage, 'creative');
  assert.deepEqual(stored, []);
  assert.deepEqual(calls.map(([path, , method]) => [path, method]), [['2', undefined], ['3', undefined], ['5', undefined]]);
  await assert.rejects(mod.prepareJob('alice', { ...input, link: 'http://shop.example/' }), /HTTPS/);
  metaReads['5'] = { id: '5', owner: { id: '99' } };
  await assert.rejects(mod.prepareJob('alice', input), /no pertenece/);
  assert.deepEqual(stored, []);

  const job = { id: 'a'.repeat(64), kind: 'ad', status: 'ready', payload: JSON.stringify(prepared.payload), state: JSON.stringify(prepared.state) };
  Object.assign(fakes.prepFakes.jobs, {
    get: async () => job,
    claim: async () => ({ kind: 'claimed', job }),
    update: async (_id: string, _user: string, changes: object) => { Object.assign(job, changes); return true; },
  });
  for (let stage = 0; stage < 3; stage++) await runner.advanceJob('alice', job.id);
  await runner.advanceJob('alice', job.id);
  assert.equal(job.status, 'done');
  assert.equal(JSON.parse(job.state).instagramMedia, '5');
  assert.deepEqual(calls.filter(([, , method]) => method === 'POST'), [
    ['act_1/adcreatives', { name: 'Reel', object_id: '3', instagram_user_id: '4', source_instagram_media_id: '5', call_to_action: { type: 'SHOP_NOW', value: { link: input.link } } }, 'POST'],
    ['act_1/ads', { name: 'Reel', adset_id: '2', creative: { creative_id: '6' }, status: 'PAUSED' }, 'POST'],
  ]);
});

test('sharing one reader keeps the Meta reads of a load flat as ads are added', async () => {
  const { createReadMemo } = await import('../lib/meta-read-memo');
  const load = async (count: number, share: boolean) => {
    setup();
    let reads = 0;
    const counted = async (path: string) => { reads++; return path === '2' ? adset : creative; };
    const reader = share ? createReadMemo(60_000)(counted) : counted;
    const ads = Array.from({ length: count }, (_, i) => ({ ...ad('WHATSAPP_MESSAGE'), name: `ad ${i}`, source: 'upload', mediaType: 'image', creative: undefined, uploadKey: `alice/${i}` }));
    // Planning validates each ad twice, then the run stores each one.
    for (const item of [...ads, ...ads]) await mod.prepareJob('alice', item, reader);
    for (const item of ads) await mod.createJob('alice', item, undefined, reader);
    return reads;
  };
  const [plain3, shared3, shared20] = [await load(3, false), await load(3, true), await load(20, true)];
  console.log(`reads: 3 ads without sharing ${plain3}, sharing ${shared3}; 20 ads sharing ${shared20}`);
  assert.equal(shared3, 2);
  assert.equal(shared20, 2);
  assert.ok(plain3 >= 18);
});

test('an own WhatsApp message is checked before creating and confirmed on the creative Meta saved', async () => {
  setup();
  const welcome = JSON.stringify({ media_type: 'text', text_format: { customer_action_type: 'ice_breakers', message: { text: 'Hola', ice_breakers: [{ title: 'Quiero A' }] } } });
  const spec = (raw?: string) => ({ ...creative.object_story_spec, link_data: { ...creative.object_story_spec.link_data, ...(raw ? { page_welcome_message: raw } : {}) } });
  let model = spec(welcome), saved = spec(welcome), destination = 'WHATSAPP';
  fakes.prepFakes.meta = async (path: string) => path === '2' ? { ...adset, destination_type: destination } : path === '7' ? { status: 'PAUSED' } : path === '6' ? { object_story_spec: saved } : { ...creative, object_story_spec: model };
  const input = { ...ad('WHATSAPP_MESSAGE'), source: 'drive', creative: undefined, drive: 'x', whatsappMessage: 'Quiero B' };
  const prepared = await mod.prepareJob('alice', input);
  assert.equal(prepared.payload.whatsappMessage, 'Quiero B');
  await assert.rejects(mod.prepareJob('alice', { ...ad('WHATSAPP_MESSAGE'), whatsappMessage: 'Quiero B' }), /archivo nuevo/);
  destination = 'WEBSITE';
  await assert.rejects(mod.prepareJob('alice', input), /sólo vale para anuncios de WhatsApp/);
  destination = 'WHATSAPP';
  model = spec();
  await assert.rejects(mod.prepareJob('alice', input), /no tiene un mensaje de WhatsApp/);

  const verify = async () => {
    const job = { id: 'b'.repeat(64), kind: 'ad', status: 'ready', payload: JSON.stringify(prepared.payload), state: JSON.stringify({ ...prepared.state, stage: 'verify', creativeId: '6', adId: '7' }) };
    Object.assign(fakes.prepFakes.jobs, { get: async () => job, claim: async () => ({ kind: 'claimed', job }), update: async (_id: string, _user: string, changes: object) => { Object.assign(job, changes); return true; } });
    return runner.advanceJob('alice', job.id).catch((error: Error) => ({ status: 'threw', state: { error: error.message } }));
  };
  const lost = await verify();
  assert.equal(lost.status, 'failed');
  assert.match(lost.state.error, /no confirmó su mensaje de WhatsApp/);
  saved = spec(welcome.replace('Quiero A', 'Quiero B'));
  assert.equal((await verify()).status, 'done');
});

test('a model with several destinations keeps them in the new creative and Meta has to confirm them', async () => {
  const feed = { optimization_type: 'DOF_MESSAGING_DESTINATION', call_to_actions: [
    { type: 'MESSAGE_PAGE', value: { app_destination: 'MESSENGER', link: 'https://example.com/' } },
    { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP', link: 'https://example.com/wa' } }] };
  const base = { id: '9', account_id: 'act_1', asset_feed_spec: feed, object_story_spec: { page_id: '3', link_data: { image_hash: 'h', link: 'https://example.com/', message: 'Hola', name: 'Plan', call_to_action: { type: 'MESSAGE_PAGE', value: { app_destination: 'MESSENGER', link: 'https://example.com/' } } } } };
  const input = { ...ad('MESSAGE_PAGE'), link: 'https://example.com/', source: 'upload', mediaType: 'image', creative: undefined, uploadKey: 'alice/1' };
  const run = async (confirmed: unknown) => {
    setup();
    const posts: [string, Record<string, unknown>][] = [];
    const reads = (destination: string) => async (path: string, params: Record<string, unknown> = {}, method?: string) => {
      if (method === 'POST') { posts.push([path, params]); return { id: path === 'act_1/adcreatives' ? '6' : '7' }; }
      if (path === '2') return { ...adset, destination_type: destination };
      if (path === '9') return base;
      if (path === '6') return { asset_feed_spec: confirmed };
      if (path === '7') return { status: 'PAUSED' };
      return {};
    };
    fakes.prepFakes.meta = reads('WHATSAPP');
    await assert.rejects(mod.prepareJob('alice', { ...input, cta: 'WHATSAPP_MESSAGE' }));
    fakes.prepFakes.meta = reads('MESSAGING_MESSENGER_WHATSAPP');
    await assert.rejects(mod.prepareJob('alice', { ...input, link: 'https://otro.example/' }), /se heredan del anuncio base/);
    const prepared = await mod.prepareJob('alice', input);
    const job = { id: 'b'.repeat(64), kind: 'ad', status: 'ready', payload: JSON.stringify(prepared.payload), state: JSON.stringify({ ...prepared.state, stage: 'creative', imageHash: 'new' }) };
    Object.assign(fakes.prepFakes.jobs, { get: async () => job, claim: async () => ({ kind: 'claimed', job }), update: async (_id: string, _user: string, changes: object) => { Object.assign(job, changes); return true; } });
    for (let stage = 0; stage < 3; stage++) await runner.advanceJob('alice', job.id).catch(() => {});
    assert.deepEqual(posts.find(([path]) => path === 'act_1/adcreatives')?.[1].asset_feed_spec, feed);
    assert.equal(posts.find(([path]) => path === 'act_1/ads')?.[1].status, 'PAUSED');
    return job;
  };
  assert.equal((await run(feed)).status, 'done');
  const lost = await run({ ...feed, call_to_actions: feed.call_to_actions.slice(0, 1) });
  assert.notEqual(lost.status, 'done');
  assert.match(lost.state, /no confirmó sus destinos/);
});
