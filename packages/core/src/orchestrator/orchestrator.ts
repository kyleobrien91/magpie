import { randomUUID } from 'node:crypto';
import {
  AUTOMATED_ACTIVE_STATES,
  ConflictError,
  Stage2VerdictSchema,
  UNCONTACTED_PENDING_STATES,
  USER_OWNED_ACTIVE_STATES,
  healthStatusToBucket,
  type ConnectorHealthBucket,
  type DonorDeviceSuggestion,
  type IAvailabilityProvider,
  type INotificationProvider,
  type IPlatformConnector,
  type IStorageProvider,
  type Lead,
  type Listing,
  type PendingDraft,
  type PluginsConfig,
  type UserProfile,
  type WantedItem,
} from '@magpie/contracts';
import { AIQueuePausedError, type AIProviderRouter } from '../ai/router.js';
import { evaluateStage1 } from '../matching/stage1.js';
import { applyConfidenceThresholds } from '../matching/stage2.js';
import type { ActionTokenService } from '../security/action-tokens.js';
import { validateOutgoingMessage, wrapUntrustedData } from '../security/guardrails.js';

export interface OrchestratorOptions {
  config: PluginsConfig;
  storage: IStorageProvider;
  aiRouter: AIProviderRouter;
  connectors: Map<string, IPlatformConnector>;
  availabilityProvider?: IAvailabilityProvider;
  notifier?: INotificationProvider;
  actionTokens?: ActionTokenService;
  userProfile: UserProfile;
  clock?: () => Date;
}

export interface ScanSummary {
  wantedItemId: string;
  discovered: number;
  stage1Passed: number;
  stage2Matched: number;
  leadsCreated: Lead[];
  connectorErrors: Array<{ connectorId: string; error: string }>;
  pausedQueues: string[];
}

export interface FulfilmentResult {
  item: WantedItem;
  lead: Lead;
  fulfilmentEventId?: string;
  undoToken?: string;
  cancelPendingLeads: Lead[];
  manualCancelLeads: Lead[];
  dismissedLeads: Lead[];
}

export interface UndoResult {
  item: WantedItem;
  collectedLeadRestored: Lead;
  restoredLeads: Lead[];
  cancelledJobs: number;
}

export class MagpieOrchestrator {
  private readonly config: PluginsConfig;
  private readonly storage: IStorageProvider;
  private readonly aiRouter: AIProviderRouter;
  private readonly connectors: Map<string, IPlatformConnector>;
  private readonly availabilityProvider?: IAvailabilityProvider;
  private readonly notifier?: INotificationProvider;
  private readonly actionTokens?: ActionTokenService;
  private readonly userProfile: UserProfile;
  private readonly clock: () => Date;
  private readonly connectorHealth = new Map<string, ConnectorHealthBucket>();

  constructor(options: OrchestratorOptions) {
    this.config = options.config;
    this.storage = options.storage;
    this.aiRouter = options.aiRouter;
    this.connectors = options.connectors;
    this.availabilityProvider = options.availabilityProvider;
    this.notifier = options.notifier;
    this.actionTokens = options.actionTokens;
    this.userProfile = options.userProfile;
    this.clock = options.clock ?? (() => new Date());
  }

  getConnectorHealth(connectorId: string): ConnectorHealthBucket {
    return this.connectorHealth.get(connectorId) ?? 'Healthy';
  }

  /**
   * AI-assisted intake: expands plain-English prompt into a DraftIntake WantedItem.
   * Any suggested donor devices are explicitly marked `approved: false`.
   */
  async intakeItem(rawPrompt: string, overrides?: Partial<WantedItem>): Promise<WantedItem> {
    const nowIso = this.clock().toISOString();
    const res = await this.aiRouter.completeText<string>(
      'intake',
      `Expand this London free-item request into structured criteria:\n${rawPrompt}`,
    );

    const donorSuggestions: DonorDeviceSuggestion[] = (
      overrides?.donorDeviceSuggestions ?? []
    ).map((d) => ({ ...d, approved: false }));

    const item: WantedItem = {
      id: overrides?.id ?? randomUUID(),
      rawPrompt,
      title: overrides?.title ?? rawPrompt.slice(0, 80),
      category: overrides?.category ?? 'General',
      inclusionKeywords: overrides?.inclusionKeywords ?? [],
      strongKeywords: overrides?.strongKeywords ?? [],
      donorDeviceSuggestions: donorSuggestions,
      exclusionKeywords: overrides?.exclusionKeywords ?? [],
      conditionRules: overrides?.conditionRules ?? res.value,
      quantityNeeded: overrides?.quantityNeeded ?? 1,
      quantityCollected: 0,
      maxTravelMinutesOverride: overrides?.maxTravelMinutesOverride,
      transportModeOverride: overrides?.transportModeOverride,
      haulageRequirement: overrides?.haulageRequirement ?? 'fits_in_backpack',
      autonomyMode: overrides?.autonomyMode ?? this.userProfile.defaultAutonomyMode,
      status: 'DraftIntake',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    return this.storage.wantedItems.create(item);
  }

  activateItem(itemId: string, approveDonorNames: string[] = []): WantedItem {
    const item = this.storage.wantedItems.get(itemId);
    if (!item) throw new Error(`WantedItem not found: ${itemId}`);

    const approveSet = new Set(approveDonorNames.map((n) => n.toLowerCase()));
    const updatedDonors = item.donorDeviceSuggestions.map((d) => ({
      ...d,
      approved: approveSet.has(d.name.toLowerCase()) ? true : d.approved,
    }));

    return this.storage.wantedItems.update(itemId, {
      donorDeviceSuggestions: updatedDonors,
      status: 'Searching',
      updatedAt: this.clock().toISOString(),
    });
  }

  async scanItem(wantedItemId: string): Promise<ScanSummary> {
    const item = this.storage.wantedItems.get(wantedItemId);
    if (!item) throw new Error(`WantedItem not found: ${wantedItemId}`);
    if (item.status !== 'Searching') {
      return {
        wantedItemId,
        discovered: 0,
        stage1Passed: 0,
        stage2Matched: 0,
        leadsCreated: [],
        connectorErrors: [],
        pausedQueues: [],
      };
    }

    const summary: ScanSummary = {
      wantedItemId,
      discovered: 0,
      stage1Passed: 0,
      stage2Matched: 0,
      leadsCreated: [],
      connectorErrors: [],
      pausedQueues: [],
    };

    const existingLeads = this.storage.leads.listByItem(wantedItemId);
    const existingListingIds = new Set(existingLeads.map((l) => l.listingId));
    const todayPrefix = this.clock().toISOString().slice(0, 10);
    let unknownLocationUsedToday = existingLeads.filter((l) => {
      if (l.createdAt.slice(0, 10) !== todayPrefix) return false;
      const storedListing = this.storage.listings.getById(l.listingId);
      return storedListing?.locationPrecision === 'unknown';
    }).length;

    for (const [connectorId, connector] of this.connectors.entries()) {
      const connectorCfg = this.config.connectors[connectorId];
      if (connectorCfg && !connectorCfg.enabled) {
        this.connectorHealth.set(connectorId, 'Disabled');
        continue;
      }

      try {
        const health = await connector.healthCheck();
        const bucket = healthStatusToBucket(health.status, true);
        this.connectorHealth.set(connectorId, bucket);
        if (bucket === 'AuthRequired') {
          summary.connectorErrors.push({
            connectorId,
            error: `Connector requires auth: ${connector.getAuthInstructions()}`,
          });
          continue;
        }

        const discovery = await connector.discoverListings(item, {
          originOutcode: this.userProfile.originOutcode,
          maxTravelMinutes:
            item.maxTravelMinutesOverride ?? this.userProfile.defaultMaxTravelMinutes,
        });

        for (const raw of discovery.listings) {
          summary.discovered += 1;
          const nowIso = this.clock().toISOString();
          const maxTravelMinutes =
            item.maxTravelMinutesOverride ?? this.userProfile.defaultMaxTravelMinutes;
          const transportMode =
            item.transportModeOverride ?? this.userProfile.defaultTransportMode;
          let estimatedTravelMinutes = raw.estimatedTravelMinutes;
          if (
            estimatedTravelMinutes === undefined &&
            this.availabilityProvider &&
            raw.locationPrecision !== 'unknown'
          ) {
            const estimate = await this.availabilityProvider.estimateTravel(
              this.userProfile.originOutcode,
              {
                approximateLocation: raw.approximateLocation,
                locationPrecision: raw.locationPrecision,
                latitude: raw.latitude,
                longitude: raw.longitude,
              },
              transportMode,
              maxTravelMinutes,
              this.config.core.borderlineTravelMarginPercent,
            );
            estimatedTravelMinutes = estimate.estimatedMinutes;
          }

          const listing: Listing = this.storage.listings.upsertByExternalId({
            id: `${connectorId}:${raw.externalId}`,
            platform: connectorId,
            externalId: raw.externalId,
            url: raw.url,
            title: raw.title,
            description: raw.description,
            price: raw.price,
            isFree: raw.isFree,
            photos: raw.photos,
            approximateLocation: raw.approximateLocation,
            locationPrecision: raw.locationPrecision,
            latitude: raw.latitude,
            longitude: raw.longitude,
            estimatedTravelMinutes,
            postedAt: raw.postedAt,
            giverHandle: raw.giverHandle,
            status: raw.status,
            travelBorderline: false,
            createdAt: nowIso,
            updatedAt: nowIso,
          });

          if (existingListingIds.has(listing.id)) {
            continue;
          }

          const s1 = evaluateStage1(item, listing, {
            defaultMaxTravelMinutes: this.userProfile.defaultMaxTravelMinutes,
            borderlineTravelMarginPercent: this.config.core.borderlineTravelMarginPercent,
            unknownLocationDailyCap: this.config.core.unknownLocationDailyCapPhase1,
            unknownLocationUsedToday,
            requireTravelEstimate: this.availabilityProvider !== undefined,
          });

          if (!s1.passed) {
            continue;
          }
          if (s1.travelBorderline && !listing.travelBorderline) {
            this.storage.listings.upsertByExternalId({
              ...listing,
              travelBorderline: true,
              updatedAt: this.clock().toISOString(),
            });
          }
          if (s1.matchedUnknownLocation) {
            unknownLocationUsedToday += 1;
          }
          summary.stage1Passed += 1;

          const prompt = [
            `Wanted item: ${item.title}`,
            `Condition rules: ${item.conditionRules}`,
            wrapUntrustedData('listing_title', listing.title),
            wrapUntrustedData('listing_description', listing.description),
            'Return strict JSON matching Stage2VerdictSchema.',
          ].join('\n');

          let aiResult;
          try {
            aiResult =
              listing.photos.length > 0
                ? await this.aiRouter.analyzeMultimodal(
                    prompt,
                    listing.photos.map((url) => ({ mimeType: 'image/jpeg', url })),
                    Stage2VerdictSchema,
                  )
                : await this.aiRouter.completeText(
                    'stage2_match_text',
                    prompt,
                    Stage2VerdictSchema,
                  );
          } catch (aiErr) {
            if (aiErr instanceof AIQueuePausedError) {
              if (!summary.pausedQueues.includes(aiErr.taskClass)) {
                summary.pausedQueues.push(aiErr.taskClass);
              }
              // Keep connector Healthy; leave Stage-1 survivor unprocessed until quota resets.
              continue;
            }
            throw aiErr;
          }

          const routing = applyConfidenceThresholds(
            aiResult.value,
            this.config.core.confidenceThresholds,
          );

          if (routing.effectiveVerdict === 'NO_MATCH') {
            this.storage.auditLogs.append({
              id: randomUUID(),
              entityType: 'listing',
              entityId: listing.id,
              event: 'stage2_rejected',
              detail: {
                rawVerdict: routing.rawVerdict,
                confidence: routing.confidence,
                reasoning: routing.reasoning,
              },
              createdAt: this.clock().toISOString(),
            });
            continue;
          }

          summary.stage2Matched += 1;

          const lead = await this.createAndDispatchLead(
            item,
            listing,
            connector,
            routing.effectiveVerdict,
            aiResult.value,
            routing.clarifyingQuestions,
          );
          existingListingIds.add(listing.id);
          summary.leadsCreated.push(lead);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.connectorHealth.set(connectorId, 'Degraded');
        summary.connectorErrors.push({ connectorId, error: message });
      }
    }

    return summary;
  }

  /**
   * User confirms pickup for a PickupScheduled lead.
   * Implements state-preserving Undo grace window + automatic cancellation scheduling
   * for automated active leads and ManualCancelRequired for user-owned/manual active leads.
   */
  async confirmPickedUp(leadId: string): Promise<FulfilmentResult> {
    const now = this.clock();
    const nowIso = now.toISOString();
    const lead = this.storage.leads.getById(leadId);
    if (!lead) throw new Error(`Lead not found: ${leadId}`);

    const executeAtomic = <T>(fn: () => T): T =>
      this.storage.runInTransaction ? this.storage.runInTransaction(fn) : fn();

    return executeAtomic(() => {
      const currentItem = this.storage.wantedItems.get(lead.wantedItemId);
      if (!currentItem) throw new Error(`WantedItem not found: ${lead.wantedItemId}`);
      if (currentItem.status !== 'Searching') {
        throw new ConflictError(
          `Cannot confirm pickup while item ${currentItem.id} is in status ${currentItem.status}`,
        );
      }

      const willFulfil = currentItem.quantityCollected + 1 >= currentItem.quantityNeeded;
      const fulfilmentEventId = willFulfil ? randomUUID() : undefined;

      const collectedLead = this.storage.leads.transitionState(leadId, 'Collected', {
        expectedState: 'PickupScheduled',
        patch: { fulfilmentEventId, updatedAt: nowIso },
      });

      const updatedCountItem = this.storage.wantedItems.adjustCollectedCount(
        lead.wantedItemId,
        1,
      );

      if (!willFulfil || !fulfilmentEventId) {
        return {
          item: updatedCountItem,
          lead: collectedLead,
          cancelPendingLeads: [],
          manualCancelLeads: [],
          dismissedLeads: [],
        };
      }

      const fulfilledItem = this.storage.wantedItems.update(updatedCountItem.id, {
        status: 'Fulfilled',
        updatedAt: nowIso,
      });

      const graceMs = this.config.core.undoGraceWindowSeconds * 1000;
      const cancelRunAtIso = new Date(now.getTime() + graceMs).toISOString();

      const activeLeads = this.storage.leads
        .listActiveByItem(updatedCountItem.id)
        .filter((l) => l.id !== leadId);

      const cancelPendingLeads: Lead[] = [];
      const manualCancelLeads: Lead[] = [];
      const dismissedLeads: Lead[] = [];

      for (const other of activeLeads) {
        if (UNCONTACTED_PENDING_STATES.has(other.state)) {
          dismissedLeads.push(
            this.storage.leads.transitionState(other.id, 'Dismissed', {
              patch: { fulfilmentEventId, updatedAt: nowIso },
            }),
          );
          continue;
        }

        const isUserOwned =
          USER_OWNED_ACTIVE_STATES.has(other.state) ||
          (other.isManual &&
            (other.state === 'OutreachSent' ||
              other.state === 'Clarifying' ||
              other.state === 'Coordinating' ||
              other.state === 'PickupScheduled'));

        if (isUserOwned) {
          manualCancelLeads.push(
            this.storage.leads.transitionState(other.id, 'ManualCancelRequired', {
              capturePriorState: true,
              patch: { fulfilmentEventId, updatedAt: nowIso },
            }),
          );
          continue;
        }

        if (AUTOMATED_ACTIVE_STATES.has(other.state)) {
          const transitioned = this.storage.leads.transitionState(other.id, 'CancelPending', {
            capturePriorState: true,
            patch: { fulfilmentEventId, updatedAt: nowIso },
          });
          this.storage.jobs.enqueue({
            id: randomUUID(),
            jobKey: `auto_cancel:${fulfilmentEventId}:${other.id}`,
            type: 'auto_cancel_lead',
            payload: {
              leadId: other.id,
              fulfilmentEventId,
            },
            runAt: cancelRunAtIso,
          });
          cancelPendingLeads.push(transitioned);
        }
      }

      this.storage.auditLogs.append({
        id: randomUUID(),
        entityType: 'wanted_item',
        entityId: fulfilledItem.id,
        event: 'item_fulfilled',
        detail: {
          fulfilmentEventId,
          collectedLeadId: collectedLead.id,
          cancelPendingCount: cancelPendingLeads.length,
          manualCancelCount: manualCancelLeads.length,
          dismissedCount: dismissedLeads.length,
        },
        createdAt: nowIso,
      });

      let undoToken: string | undefined;
      if (this.actionTokens) {
        undoToken = this.actionTokens.issue(
          {
            action: 'undo',
            leadId: collectedLead.id,
            fulfilmentEventId,
          },
          now.getTime(),
        ).token;
      }

      return {
        item: fulfilledItem,
        lead: collectedLead,
        fulfilmentEventId,
        undoToken,
        cancelPendingLeads,
        manualCancelLeads,
        dismissedLeads,
      };
    });
  }

  /**
   * Reverts a fulfilment within the grace window: cancels pending auto-cancel jobs,
   * decrements quantityCollected, reopens item Fulfilled -> Searching, restores collected lead
   * to PickupScheduled, and restores every CancelPending / ManualCancelRequired lead to exact priorState.
   */
  undoFulfilment(
    collectedLeadId: string,
    fulfilmentEventId: string,
  ): UndoResult {
    const now = this.clock();
    const nowIso = now.toISOString();
    const executeAtomic = <T>(fn: () => T): T =>
      this.storage.runInTransaction ? this.storage.runInTransaction(fn) : fn();

    return executeAtomic(() => {
      const collectedLead = this.storage.leads.getById(collectedLeadId);
      if (!collectedLead) throw new Error(`Lead not found: ${collectedLeadId}`);
      if (collectedLead.state !== 'Collected') {
        throw new ConflictError(
          `Lead ${collectedLeadId} is not Collected (current state: ${collectedLead.state})`,
        );
      }
      if (collectedLead.fulfilmentEventId !== fulfilmentEventId) {
        throw new ConflictError(
          `Stale or mismatched fulfilmentEventId for lead ${collectedLeadId}`,
        );
      }

      // Time-based enforcement of Undo grace window even if cancel jobs have not yet run
      const fulfilLog = this.storage.auditLogs
        .query({ entityType: 'wanted_item', entityId: collectedLead.wantedItemId })
        .find(
          (entry) =>
            entry.event === 'item_fulfilled' &&
            entry.detail?.['fulfilmentEventId'] === fulfilmentEventId,
        );
      if (fulfilLog) {
        const deadlineMs =
          new Date(fulfilLog.createdAt).getTime() +
          this.config.core.undoGraceWindowSeconds * 1000;
        if (now.getTime() > deadlineMs) {
          throw new ConflictError(
            `Undo grace window expired for fulfilment ${fulfilmentEventId}`,
          );
        }
      }

      const allLeads = this.storage.leads.listByItem(collectedLead.wantedItemId);
      const alreadyCancelled = allLeads.some(
        (candidate) =>
          candidate.fulfilmentEventId === fulfilmentEventId &&
          candidate.state === 'AutoCancelled',
      );
      if (alreadyCancelled) {
        throw new ConflictError(
          `Undo window already elapsed for fulfilment ${fulfilmentEventId}: sibling lead(s) already AutoCancelled`,
        );
      }

      const collectedLeadRestored = this.storage.leads.transitionState(
        collectedLeadId,
        'PickupScheduled',
        {
          expectedState: 'Collected',
          patch: { fulfilmentEventId: undefined, updatedAt: nowIso },
        },
      );

      this.storage.wantedItems.adjustCollectedCount(collectedLead.wantedItemId, -1);
      const item = this.storage.wantedItems.setStatus(
        collectedLead.wantedItemId,
        'Searching',
      );

      const restoredLeads: Lead[] = [];
      let cancelledJobs = 0;

      for (const candidate of allLeads) {
        if (candidate.id === collectedLeadId) continue;
        if (candidate.fulfilmentEventId !== fulfilmentEventId) continue;
        if (
          (candidate.state === 'CancelPending' ||
            candidate.state === 'ManualCancelRequired') &&
          candidate.priorState
        ) {
          cancelledJobs += this.storage.jobs.cancelByKey(
            `auto_cancel:${fulfilmentEventId}:${candidate.id}`,
          );
          restoredLeads.push(
            this.storage.leads.transitionState(candidate.id, candidate.priorState, {
              patch: {
                priorState: undefined,
                fulfilmentEventId: undefined,
                updatedAt: nowIso,
              },
            }),
          );
        }
      }

      return {
        item,
        collectedLeadRestored,
        restoredLeads,
        cancelledJobs,
      };
    });
  }

  /**
   * Processes due `auto_cancel_lead` jobs once the grace window expires.
   */
  async processDueJobs(): Promise<{ processed: number; autoCancelled: Lead[] }> {
    const nowIso = this.clock().toISOString();
    let processed = 0;
    const autoCancelled: Lead[] = [];

    while (true) {
      const job = this.storage.jobs.claimNext(nowIso);
      if (!job) break;
      processed += 1;

      try {
        if (job.type === 'auto_cancel_lead') {
          const leadId = String(job.payload.leadId);
          const lead = await this.executeLeadCancellation(leadId);
          if (lead) autoCancelled.push(lead);
        }
        this.storage.jobs.ack(job.id);
      } catch (err) {
        const retryAt = new Date(this.clock().getTime() + 60_000).toISOString();
        this.storage.jobs.failWithBackoff(
          job.id,
          err instanceof Error ? err.message : String(err),
          retryAt,
        );
      }
    }

    return { processed, autoCancelled };
  }

  async sendNowCancellation(leadId: string): Promise<Lead | undefined> {
    const lead = this.storage.leads.getById(leadId);
    if (!lead || lead.state !== 'CancelPending') return undefined;
    if (lead.fulfilmentEventId) {
      this.storage.jobs.cancelByKey(
        `auto_cancel:${lead.fulfilmentEventId}:${lead.id}`,
      );
    }
    return this.executeLeadCancellation(leadId);
  }

  private async executeLeadCancellation(leadId: string): Promise<Lead | undefined> {
    const lead = this.storage.leads.getById(leadId);
    if (!lead || lead.state !== 'CancelPending') return undefined;

    const listing = this.storage.listings.getById(lead.listingId);
    const connector = this.connectors.get(lead.platform);
    const cancelText =
      'Hi, thanks very much for getting back to me — I managed to pick one up elsewhere, so please pass this on to the next person. Thanks again!';

    const policy = validateOutgoingMessage(cancelText);
    if (!policy.allowed) {
      throw new Error(`Guardrail blocked cancellation message: ${JSON.stringify(policy.violations)}`);
    }

    const dryRun = this.isDryRunForConnector(lead.platform);
    const idempotencyKey = `cancel:${lead.id}`;

    if (connector && listing && connector.capabilities.supportsMessaging && !dryRun) {
      const { message, created } = this.storage.messages.appendWithIdempotencyKey({
        id: randomUUID(),
        leadId: lead.id,
        direction: 'outbound',
        body: cancelText,
        idempotencyKey,
        sendStatus: 'sending',
        createdAt: this.clock().toISOString(),
      });
      if (created) {
        const res = await connector.sendMessage(
          listing.externalId,
          lead.externalThreadId,
          cancelText,
          idempotencyKey,
        );
        this.storage.messages.markSendStatus(message.id, 'sent', res.externalMessageId);
      }
    } else {
      this.storage.messages.appendWithIdempotencyKey({
        id: randomUUID(),
        leadId: lead.id,
        direction: 'system',
        body: `[DRY-RUN/NO-SEND] ${cancelText}`,
        idempotencyKey,
        sendStatus: 'sent',
        createdAt: this.clock().toISOString(),
      });
    }

    return this.storage.leads.transitionState(lead.id, 'AutoCancelled', {
      expectedState: 'CancelPending',
      patch: { updatedAt: this.clock().toISOString() },
    });
  }

  private async createAndDispatchLead(
    item: WantedItem,
    listing: Listing,
    connector: IPlatformConnector,
    effectiveVerdict: 'MATCH_HIGH' | 'MATCH_UNCERTAIN',
    rawVerdict: Lead['stage2Verdict'],
    clarifyingQuestions: string[],
  ): Promise<Lead> {
    const nowIso = this.clock().toISOString();
    const isDegraded = this.getConnectorHealth(connector.id) === 'Degraded';
    const capabilityReadOnly = !connector.capabilities.supportsMessaging || isDegraded;

    const baseDraft = this.buildInitialDraft(
      item,
      effectiveVerdict,
      clarifyingQuestions,
    );
    const policy = validateOutgoingMessage(baseDraft);
    if (!policy.allowed) {
      throw new Error(`Guardrail blocked initial draft: ${JSON.stringify(policy.violations)}`);
    }

    const lead = this.storage.leads.create({
      id: randomUUID(),
      wantedItemId: item.id,
      listingId: listing.id,
      platform: connector.id,
      state: 'Detected',
      isManual: capabilityReadOnly,
      aiPaused: false,
      stage2Verdict: rawVerdict,
      draftVersion: 0,
      version: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const draft: PendingDraft = {
      draftId: randomUUID(),
      draftVersion: 1,
      text: baseDraft,
      createdAt: nowIso,
    };

    if (capabilityReadOnly) {
      this.storage.leads.updateDraft(lead.id, draft);
      const manualLead = this.storage.leads.transitionState(
        lead.id,
        'ManualOutreachPending',
        {
          expectedState: 'Detected',
          patch: { isManual: true, updatedAt: nowIso },
        },
      );
      await this.notifier?.sendAlert(
        {
          dedupKey: `manual_outreach:${lead.id}`,
          category: 'manual_outreach',
          title: `Magpie: Manual claim ready (${item.title})`,
          body: `Open listing on ${connector.id} and paste pre-drafted message.`,
          deepLinkUrl: listing.url,
          urgent: true,
        },
        [{ label: 'Open Listing', type: 'view', url: listing.url }],
      );
      return manualLead;
    }

    if (item.autonomyMode === 'Draft-Only') {
      this.storage.leads.updateDraft(lead.id, draft);
      const pendingLead = this.storage.leads.transitionState(lead.id, 'OutreachPending', {
        expectedState: 'Detected',
        patch: { updatedAt: nowIso },
      });
      await this.notifier?.sendAlert(
        {
          dedupKey: `draft_ready:${lead.id}:v1`,
          category: 'draft_ready',
          title: `Magpie: Draft ready (${item.title})`,
          body: 'Tap to review and approve initial message.',
          urgent: true,
        },
        [],
      );
      return pendingLead;
    }

    // Semi-Auto (or Full Autopilot): send initial claim/clarify message with idempotencyKey
    const idempotencyKey = `initial:${lead.id}`;
    const dryRun = this.isDryRunForConnector(connector.id);
    let externalThreadId: string | undefined;

    const { message } = this.storage.messages.appendWithIdempotencyKey({
      id: randomUUID(),
      leadId: lead.id,
      direction: 'outbound',
      body: baseDraft,
      idempotencyKey,
      sendStatus: dryRun ? 'sent' : 'sending',
      createdAt: nowIso,
    });

    if (!dryRun) {
      const sent = await connector.sendMessage(
        listing.externalId,
        undefined,
        baseDraft,
        idempotencyKey,
      );
      externalThreadId = sent.externalThreadId;
      this.storage.messages.markSendStatus(message.id, 'sent', sent.externalMessageId);
    }

    return this.storage.leads.transitionState(lead.id, 'OutreachSent', {
      expectedState: 'Detected',
      patch: { externalThreadId, updatedAt: nowIso },
    });
  }

  private buildInitialDraft(
    item: WantedItem,
    verdict: 'MATCH_HIGH' | 'MATCH_UNCERTAIN',
    clarifyingQuestions: string[],
  ): string {
    const base = `Hi, I'm ${this.userProfile.firstName} (around ${this.userProfile.originOutcode}). Is this ${item.title} still available? I can collect during my usual London availability.`;
    if (verdict === 'MATCH_UNCERTAIN' && clarifyingQuestions.length > 0) {
      return `${base} Quick question before collecting: ${clarifyingQuestions[0]}`;
    }
    return base;
  }

  private isDryRunForConnector(connectorId: string): boolean {
    if (this.config.core.dryRun) return true;
    return this.config.connectors[connectorId]?.dryRun ?? false;
  }
}
