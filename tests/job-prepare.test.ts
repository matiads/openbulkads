import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
// prepareJob runs every createJob check without storing a job; createJob keeps storing.
const fakes = globalThis as typeof globalThis & { prepFakes: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const virtual: Record<string, string> = {
  server: `export const meta=()=>Promise.resolve(globalThis.prepFakes.meta);`,
  'media/storage': `export const mediaStore=()=>Promise.resolve({head:async()=>({size:1})});`,
  repositories: `export const repositories=()=>Promise.resolve({jobs:globalThis.prepFakes.jobs});`,
  'recovery-source': `export const recoverySource=()=>Promise.reject(new Error('unused'));`,
  'meta-core': `export class MetaError extends Error {}; export const newStory=()=>({}); export const account=x=>x; export const id=x=>x; export const allPages=()=>[]; export const driveUrl=()=>{};`,
};
const result = await build({entryPoints:['lib/job-create.ts'], bundle:true, write:false, platform:'node', format:'esm', plugins:[{name:'fake-boundaries',setup(plugin){
  plugin.onResolve({filter:/^@\/lib\/media\/storage$/},()=>({path:'media/storage',namespace:'fake'}));
  plugin.onResolve({filter:/^@\/lib\/(server|repositories|meta-core|recovery-source)$/}, args=>({path:args.path.slice(6),namespace:'fake'}));
  plugin.onResolve({filter:/^\.\/meta-core$/},()=>({path:'meta-core',namespace:'fake'}));
  plugin.onLoad({filter:/.*/,namespace:'fake'},args=>({contents:virtual[args.path],loader:'js'}));
}}]});
const mod = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);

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
