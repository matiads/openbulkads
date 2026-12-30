import { targetingForCopy, verifySelection } from "./audience-targeting";
import { hasWhatsappOverride, keepsWhatsappMessage } from "@/lib/whatsapp-message";
import { keepsFeed } from "@/lib/model";
import { recoverySource } from "@/lib/recovery-source";
import { repositories } from "@/lib/repositories";
import { canResumeRejectedJob } from "@/lib/media-retry";
import { buildRecovery, canAutoRecover } from "@/lib/attribution-recovery";
import { buildCampaignParams, buildAdSetParams } from "@/lib/campaign-build";
import { meta, connection } from "@/lib/server";
import { mediaStore } from "@/lib/media/storage";
import { account, newStory, MetaError } from "@/lib/meta-core";
import { download, uploadMeta } from "@/lib/media";
import { jobErrorAction } from "@/lib/job-errors";
import { explainLeadTermsError, inspectLeadSetup, leadFormId, validateLeadSetup } from "@/lib/lead-form";

// Advances one owner-scoped job by a single stage. Shared by PATCH /api/jobs and server-side runs.
// Returns the job as the client sees it; throws only before the job is claimed (or on a lost claim).
export async function advanceJob(user: string, jobId: unknown, retryPreparation?: unknown) {
  let job: any,
    original: any,
    mutation = false,
    currentState: any;
  try {
    if (typeof jobId !== "string" || !/^[a-f0-9]{64}$/.test(jobId)) throw new Error("Trabajo inválido.");
    const jobs = (await repositories()).jobs;
    job = await jobs.get(jobId, user);
    if (!job) throw new Error("Trabajo inexistente.");
    if (job.kind === "audience") throw new Error("Retomá el plan completo de públicos.");
    if (retryPreparation === true) {
      if (job.status !== 'failed' || !canResumeRejectedJob({ ...job, state: JSON.parse(job.state) })) throw new Error("Este error no permite retomar automáticamente. Revisá el historial.");
      if (!await jobs.prepareRetry(job.id, user, Date.now())) throw new Error("El trabajo ya cambió de estado.");
      job.status = "ready";
    }
    if (!["ready", "waiting"].includes(job.status)) return { ...job, state: JSON.parse(job.state) };
    const call = await meta(user),
      c = await connection(user);
    if (c.cooldown > Date.now()) throw new MetaError("Meta necesita una pausa.", 429, "", false, Math.ceil((c.cooldown - Date.now()) / 1000));
    const claimed = await jobs.claim(job.id, user, Date.now());
    if (claimed.kind !== 'claimed') throw new Error("Este trabajo ya está en ejecución.");
    job = claimed.job;
    const p = JSON.parse(job.payload),
      s = JSON.parse(job.state);
    original = structuredClone(s);
    currentState = s;
    delete s.error;
    delete s.trace;
    delete s.wait;
    mutation = ["copy_campaign", "rename", "copy_sets", "rename_copied_set", "copy_adset", "rename_adset", "upload", "creative", "ad", "create_campaign", "create_sets"].includes(s.stage);
    let status = "ready";
    if (job.kind === "campaign") {
      if (s.stage === "create_campaign") {
        mutation = true;
        const params = buildCampaignParams(p, s.modelCampaign);
        const v = await call(p.account + "/campaigns", params, "POST");
        s.campaignId = v.id;
        if (!s.campaignId) throw new MetaError("Meta no devolvió el ID de la campaña.", 0, "", true);
        s.stage = "create_sets";
      } else if (s.stage === "create_sets") {
        mutation = false;
        const target = s.sets[s.createdSets.length];
        if (!target) throw new Error("La estructura de conjuntos está vacía.");
        const params = buildAdSetParams(p, s.model, s.campaignId, target.name);
        mutation = true;
        const v = await call(p.account + "/adsets", params, "POST");
        const newId = v.id;
        if (!newId) throw new MetaError("Meta no devolvió el ID del conjunto.", 0, "", true);
        s.createdSets.push({ id: newId, key: target.key, name: target.name });
        if (s.createdSets.length === s.sets.length) s.stage = "verify_campaign";
      } else if (s.stage === "verify_campaign") {
        const v = await call(s.campaignId, {
          fields: "id,name,status,adsets{id,name,status}",
        });
        if (v.status !== "PAUSED" || v.adsets?.data?.some((a: any) => a.status !== "PAUSED")) throw new Error("Revisá los estados de la campaña en Ads Manager.");
        s.stage = "done";
        status = "done";
      }
    } else if (job.kind === "template") {
      if (s.stage === "copy_campaign") {
        const v = await call(p.campaign + "/copies", { deep_copy: false, status_option: "PAUSED" }, "POST");
        s.campaignId = v.copied_campaign_id || v.id;
        if (!s.campaignId) throw new MetaError("Meta no devolvió el ID de campaña copiada.", 0, "", true);
        s.stage = "rename";
      } else if (s.stage === "rename") {
        await call(s.campaignId, { name: p.name, status: "PAUSED" }, "POST");
        s.stage = "copy_sets";
      } else if (s.stage === "copy_sets") {
        mutation = false;
        const source = s.sets[s.copiedSets.length];
        const recovery = s.attributionRecovery;
        if (recovery && recovery.sourceId !== source.id) throw new Error("El conjunto a recuperar no coincide con el paso pendiente.");
        if (recovery) {
          const target = await call(s.campaignId, {
            fields: "id,status,account_id",
          });
          if (target.status !== "PAUSED" || account(target.account_id) !== p.account) throw new Error("La campaña de destino debe seguir pausada y pertenecer a la misma cuenta.");
        }
        let v: any;
        if (recovery) {
          mutation = true;
          v = await call(p.account + "/adsets", { ...recovery.params, campaign_id: s.campaignId, status: "PAUSED" }, "POST");
        } else {
          try {
            mutation = true;
            v = await call(
              source.id + "/copies",
              {
                campaign_id: s.campaignId,
                deep_copy: false,
                status_option: "PAUSED",
              },
              "POST",
            );
          } catch (e) {
            const error = e as MetaError;
            if (!canAutoRecover(s, error)) throw e;
            mutation = false;
            s.attributionRejected = {
              sourceId: source.id,
              message: error.message,
              trace: error.trace,
            };
            const reference = await recoverySource(call, source.id),
              target = await call(s.campaignId, {
                fields: "id,status,account_id,daily_budget,lifetime_budget",
              });
            if (account(reference.account_id) !== p.account || reference.campaign_id !== p.campaign || account(target.account_id) !== p.account) throw new MetaError("La configuración de origen o destino no coincide con la cuenta.", 100, "", false);
            const params = buildRecovery(reference, target);
            s.attributionRecovery = { sourceId: source.id, params };
            s.note = "Meta rechazó la atribución original. Se continuará con 1 día de clic en el conjunto nuevo.";
            if (!await jobs.update(job.id, user, { state: JSON.stringify(s), status: 'ready', updated: Date.now(), expectedStatuses: ['working'] })) throw new Error('El trabajo ya cambió de estado.');
            return { id: job.id, status: "ready", state: s };
          }
        }
        const newId = v.copied_adset_id || v.id;
        if (!newId) throw new MetaError("Meta no devolvió el ID de conjunto copiado.", 0, "", true);
        s.copiedSets.push({
          id: newId,
          name: source.name,
          ...(recovery ? { attributionAdjusted: true } : {}),
        });
        delete s.attributionRecovery;
        delete s.attributionRejected;
        if (s.copiedSets.length === s.sets.length) s.stage = p.adsetName && s.copiedSets.length === 1 ? "rename_copied_set" : "verify_template";
      } else if (s.stage === "rename_copied_set") {
        await call(s.copiedSets[0].id, { ...await targetingForCopy(call,s.copiedSets[0].id,p.audiences), name: p.adsetName, status: "PAUSED" }, "POST");
        s.copiedSets[0].name = p.adsetName;
        s.stage = "verify_template";
      } else if (s.stage === "verify_template") {
        if (p.audiences) await verifySelection(call,s.copiedSets[0].id,p.audiences);
        const v = await call(s.campaignId, {
          fields: "id,name,status,adsets{id,name,status}",
        });
        if (v.status !== "PAUSED" || v.adsets?.data?.some((a: any) => a.status !== "PAUSED")) throw new Error("Revisá los estados de la plantilla en Ads Manager.");
        s.stage = "done";
        status = "done";
      }
    } else if (job.kind === "adset-copy") {
      if (s.stage === "copy_adset") {
        let v: any;
        try {
          mutation = true;
          v = await call(p.adset + "/copies", { campaign_id: p.campaign, deep_copy: false, status_option: "PAUSED" }, "POST");
        } catch (e) {
          const error = e as MetaError;
          const recoverable = !error.ambiguous && !error.wait && /atribuci[oó]n|attribution/i.test(error.message) && /1\s*d[ií]a|1\s*day/i.test(error.message);
          if (!recoverable) throw e;
          mutation = false;
          const reference = await recoverySource(call, p.adset), target = await call(p.campaign, { fields: "id,status,account_id,daily_budget,lifetime_budget" });
          if (account(reference.account_id) !== p.account || account(target.account_id) !== p.account) throw new MetaError("La configuración de origen o destino no coincide con la cuenta.", 100, "", false);
          const params = buildRecovery(reference, target, { allowActiveCampaign: true });
          mutation = true;
          v = await call(p.account + "/adsets", { ...params, name: p.name }, "POST");
          s.attributionAdjusted = true;
        }
        s.adsetId = v.copied_adset_id || v.id;
        if (!s.adsetId) throw new MetaError("Meta no devolvió el ID del conjunto copiado.", 0, "", true);
        s.stage = "rename_adset";
      } else if (s.stage === "rename_adset") {
        await call(s.adsetId, { ...await targetingForCopy(call,s.adsetId,p.audiences), name: p.name, status: "PAUSED" }, "POST");
        s.stage = "verify_adset";
      } else if (s.stage === "verify_adset") {
        await verifySelection(call,s.adsetId,p.audiences);
        const v = await call(s.adsetId, { fields: "id,name,status,campaign_id" });
        if (v.status !== "PAUSED" || v.campaign_id !== p.campaign) throw new Error("Revisá el conjunto nuevo en Ads Manager.");
        s.stage = "done";
        status = "done";
      }
    } else {
      if (s.stage === "prepare") {
        s.key = p.source === "upload" ? p.uploadKey : await download(user, p.drive);
        const object = await (await mediaStore()).get(s.key);
        if (!object) throw new Error("Archivo no disponible.");
        const reader = object.body.getReader(),
          first = await reader.read();
        await reader.cancel();
        const bytes = first.value || new Uint8Array();
        const image = (bytes[0] === 0xff && bytes[1] === 0xd8) || (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71);
        const video = new TextDecoder().decode(bytes.slice(4, 8)) === "ftyp";
        if ((p.mediaType === "image" && !image) || (p.mediaType === "video" && !video)) throw new Error("El contenido del archivo no coincide con el tipo elegido (JPG/PNG o MP4/MOV).");
        s.stage = "upload";
      } else if (s.stage === "upload") {
        const v = await uploadMeta(user, p.account, s.key, p.mediaType);
        if (p.mediaType === "image") {
          s.imageHash = (Object.values(v.images || {})[0] as any)?.hash;
          if (!s.imageHash) throw new MetaError("Meta no devolvió el hash de la imagen.", 0, "", true);
          s.stage = "creative";
        } else {
          s.videoId = v.id;
          if (!s.videoId) throw new MetaError("Meta no devolvió el ID del video.", 0, "", true);
          s.stage = "video";
        }
      } else if (s.stage === "video") {
        const v = await call(s.videoId, {
          fields: "id,status,thumbnails{uri,is_preferred}",
        });
        if (v.status?.video_status === "error") throw new Error("Meta no pudo procesar el video.");
        const thumb = v.thumbnails?.data?.find((t: any) => t.is_preferred) || v.thumbnails?.data?.[0];
        if (v.status?.video_status !== "ready" || !thumb) {
          status = "waiting";
          s.note = "Meta está procesando el video.";
        } else {
          s.thumbnail = thumb.uri;
          s.stage = "creative";
          delete s.note;
        }
      } else if (s.stage === "creative") {
        if (s.campaignKind === "LEAD_FORM") {
          s.leadSetup = await inspectLeadSetup(call, p.page, leadFormId(s.model));
          validateLeadSetup(s.leadSetup);
        }
        let v: any;
        try {
          v = await call(
            p.account + "/adcreatives",
            p.source === "instagram-post" ? {
              name: p.name,
              object_id: p.page,
              instagram_user_id: p.instagram,
              source_instagram_media_id: p.instagramMedia,
              call_to_action: { type: p.cta, value: { link: p.link } },
            } : {
              name: p.name,
              object_story_spec: newStory(p, s),
              ...(s.model?.feed ? { asset_feed_spec: s.model.feed } : {}),
              ...(p.urlTags ? { url_tags: p.urlTags } : {}),
            },
            "POST",
          );
        } catch (error) {
          throw s.campaignKind === "LEAD_FORM" && s.leadSetup
            ? explainLeadTermsError(error, s.leadSetup)
            : error;
        }
        if (!v.id) throw new MetaError("Meta no devolvió el ID del creativo.", 0, "", true);
        s.creativeId = v.id;
        s.stage = "ad";
      } else if (s.stage === "ad") {
        if (s.campaignKind === "LEAD_FORM") {
          s.leadSetup = await inspectLeadSetup(call, p.page, leadFormId(s.model));
          validateLeadSetup(s.leadSetup);
        }
        let v: any;
        try {
          v = await call(
            p.account + "/ads",
            {
              name: p.name,
              adset_id: p.adset,
              creative: { creative_id: s.creativeId },
              status: "PAUSED",
            },
            "POST",
          );
        } catch (error) {
          throw s.campaignKind === "LEAD_FORM" && s.leadSetup
            ? explainLeadTermsError(error, s.leadSetup)
            : error;
        }
        if (!v.id) throw new MetaError("Meta no devolvió el ID del anuncio.", 0, "", true);
        s.adId = v.id;
        s.stage = "verify";
      } else if (s.stage === "verify") {
        const v = await call(s.adId, { fields: "id,status,effective_status" });
        if (v.status !== "PAUSED") throw new Error("Revisá el estado del anuncio en Ads Manager.");
        if (p.source === "instagram-post") {
          const creative = await call(s.creativeId, { fields: "source_instagram_media_id" });
          if (creative.source_instagram_media_id !== p.instagramMedia) throw new Error("Meta no confirmó el ID de la publicación original.");
          s.instagramMedia = creative.source_instagram_media_id;
          s.cta = p.cta;
          s.link = p.link;
        }
        const feed = p.source === "existing" || p.source === "instagram-post" ? undefined : s.model?.feed;
        if (feed || hasWhatsappOverride(p)) {
          const creative = await call(s.creativeId, { fields: "object_story_spec,asset_feed_spec" });
          if (feed && !keepsFeed(creative.asset_feed_spec, feed)) throw new Error("El anuncio quedó creado en pausa, pero Meta no confirmó sus destinos de mensajes. Revisalo en Ads Manager antes de encenderlo.");
          if (hasWhatsappOverride(p) && !keepsWhatsappMessage(creative.object_story_spec, p)) throw new Error("El anuncio quedó creado en pausa, pero Meta no confirmó su mensaje de WhatsApp. Revisalo en Ads Manager antes de encenderlo.");
        }
        s.metaStatus = v.status;
        s.effectiveStatus = v.effective_status;
        s.stage = "done";
        status = "done";
      }
    }
    if (!await jobs.update(job.id, user, { state: JSON.stringify(s), status, updated: Date.now(), expectedStatuses: ['working'] })) throw new Error('El trabajo ya cambió de estado.');
    if (status === "done" && s.key) await mediaStore().then(store => store.delete(s.key!)).catch(() => {});
    return { id: job.id, status, state: s };
  } catch (e) {
    const error = e as MetaError;
    if (job && original) {
      const status = error.ambiguous || (mutation && !(error instanceof MetaError)) ? "uncertain" : error.wait ? "waiting" : "failed";
      const state = {
        ...(currentState || original),
        error: error.message,
        errorAction: jobErrorAction((currentState || original)?.stage, status === "uncertain"),
        trace: error.trace,
        wait: error.wait,
      };
      if (!await (await repositories()).jobs.update(job.id, user, { state: JSON.stringify(state), status, updated: Date.now(), expectedStatuses: ['working'] })) throw new Error('El trabajo ya cambió de estado.');
      return { id: job.id, status, state };
    }
    throw e;
  }
}
