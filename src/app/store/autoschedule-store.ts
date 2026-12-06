import { createStore, type StoreApi } from "zustand/vanilla";
import { immer } from "zustand/middleware/immer";
import { produce } from "immer";
import { applyFlightIdentityChange } from "../flight-identity-actions";
import type { FlightIdentity } from "../../model";
import { markActiveScheduleStale } from "../../domain/kernel/schedule-lifecycle";

import { createDefaultState } from "../../defaults";
import type { StateSaveResult } from "../../infrastructure/storage";
import type { AppState, ScheduleGroupId, ScheduleSettings } from "../../model";
import {
  createConfigurationCommands,
  type ConfigurationCommands,
} from "./configuration-commands";
import { createPolicyCommands, type PolicyCommands } from "./policy-commands";
import {
  createRecordsCommands,
  type RecordsCommands,
} from "./records-commands";
import {
  createScheduleCommands,
  type ScheduleCommands,
} from "./schedule-commands";
import type { StateCommand } from "./store-command";

export interface AutoscheduleStoreState {
  model: AppState;
  configuration: ConfigurationCommands;
  policy: PolicyCommands;
  schedule: ScheduleCommands;
  records: RecordsCommands;
  replaceModel(state: AppState): void;
  replaceModelAndPersist(
    state: AppState
  ): StateSaveResult | Promise<StateSaveResult>;
  switchGroup(groupId: ScheduleGroupId): boolean;
  isDirty(): boolean;
  hasUnexportedChanges(): boolean;
  markExported(): void;
  persist(): StateSaveResult | Promise<StateSaveResult>;
  savePolicySettings(
    settings: ScheduleSettings
  ): StateSaveResult | Promise<StateSaveResult>;
  saveFlightIdentities(
    identities: FlightIdentity[],
    fingerprint: string
  ): StateSaveResult | Promise<StateSaveResult>;
  reset(): void;
}

export type AutoscheduleStore = StoreApi<AutoscheduleStoreState>;

export interface AutoscheduleStatePersistence {
  load(): AppState;
  save(state: AppState): StateSaveResult | Promise<StateSaveResult>;
  clear(): void;
}

export interface CreateAutoscheduleStoreOptions {
  persistence: AutoscheduleStatePersistence;
  initialState?: AppState;
  validateMutation?: (before: AppState, after: AppState) => void;
}

function syncSharedProjection(model: AppState): void {
  model.shared.templates = model.templates;
  model.shared.weeklyFlightPlans = model.weeklyFlightPlans;
}

function activateSharedProjection(model: AppState): void {
  model.templates = model.shared.templates;
  model.weeklyFlightPlans = model.shared.weeklyFlightPlans;
}

function reconcileInitialProjection(model: AppState): void {
  const active = model.groups[model.activeGroupId];
  if (!active) return;
  active.staff = model.staff;
  active.flightSeasonOverrides = model.flightSeasonOverrides ?? {};
  active.flightPlanConfirmations = model.flightPlanConfirmations ?? [];
  active.halfRestSelections = model.halfRestSelections ?? [];
  if (model.flightLeaderCoverageHistory !== undefined)
    active.flightLeaderCoverageHistory = model.flightLeaderCoverageHistory;
  else delete active.flightLeaderCoverageHistory;
  active.leaveTypes = model.leaveTypes;
  active.flights = model.flights;
  active.history = model.history;
  active.dutyRosterOverrides = model.dutyRosterOverrides;
  active.latePriorityFrequencyAdjustments =
    model.latePriorityFrequencyAdjustments;
  active.ordinaryPriorityFrequencyAdjustments =
    model.ordinaryPriorityFrequencyAdjustments;
  active.assignments = model.assignments;
  active.activeScheduleDate = model.activeScheduleDate;
  active.schedulePolicyStale = model.schedulePolicyStale;
  if (model.scheduleRuleFingerprint !== undefined)
    active.scheduleRuleFingerprint = model.scheduleRuleFingerprint;
  active.positionRules = model.positionRules;
  active.settings = model.settings;
  model.shared.templates = model.templates;
  model.shared.weeklyFlightPlans = model.weeklyFlightPlans;
}

function syncActiveGroupProjection(model: AppState): void {
  const group = model.groups[model.activeGroupId];
  if (!group) return;
  group.flights = model.flights;
  group.staff = model.staff;
  group.flightSeasonOverrides = model.flightSeasonOverrides ?? {};
  group.flightPlanConfirmations = model.flightPlanConfirmations ?? [];
  group.halfRestSelections = model.halfRestSelections;
  if (model.flightLeaderCoverageHistory !== undefined)
    group.flightLeaderCoverageHistory = model.flightLeaderCoverageHistory;
  else delete group.flightLeaderCoverageHistory;
  group.leaveTypes = model.leaveTypes;
  group.history = model.history;
  group.dutyRosterOverrides = model.dutyRosterOverrides;
  group.latePriorityFrequencyAdjustments =
    model.latePriorityFrequencyAdjustments;
  group.ordinaryPriorityFrequencyAdjustments =
    model.ordinaryPriorityFrequencyAdjustments;
  group.assignments = model.assignments;
  group.activeScheduleDate = model.activeScheduleDate;
  group.schedulePolicyStale = model.schedulePolicyStale;
  group.scheduleRuleFingerprint = model.scheduleRuleFingerprint;
  group.positionRules = model.positionRules;
  group.settings = model.settings;
  syncSharedProjection(model);
}

function activateGroupProjection(
  model: AppState,
  groupId: ScheduleGroupId
): void {
  const group = model.groups[groupId];
  if (!group) return;
  model.activeGroupId = groupId;
  model.positionRules = group.positionRules;
  model.settings = group.settings;
  model.flights = group.flights;
  model.staff = group.staff;
  model.flightSeasonOverrides = group.flightSeasonOverrides ?? {};
  model.flightPlanConfirmations = group.flightPlanConfirmations ?? [];
  model.halfRestSelections = group.halfRestSelections ?? [];
  if (group.flightLeaderCoverageHistory !== undefined)
    model.flightLeaderCoverageHistory = group.flightLeaderCoverageHistory;
  else delete model.flightLeaderCoverageHistory;
  model.leaveTypes = group.leaveTypes;
  model.history = group.history;
  model.dutyRosterOverrides = group.dutyRosterOverrides;
  model.latePriorityFrequencyAdjustments =
    group.latePriorityFrequencyAdjustments;
  model.ordinaryPriorityFrequencyAdjustments =
    group.ordinaryPriorityFrequencyAdjustments;
  model.assignments = group.assignments;
  model.activeScheduleDate = group.activeScheduleDate;
  model.schedulePolicyStale = group.schedulePolicyStale;
  model.scheduleRuleFingerprint = group.scheduleRuleFingerprint;
}

function exportFingerprint(model: AppState): string {
  const { updatedAt: _updatedAt, ...exportable } = model;
  return JSON.stringify(exportable);
}

export function createAutoscheduleStore(
  options: CreateAutoscheduleStoreOptions
): AutoscheduleStore {
  const initial = options.initialState ?? options.persistence.load();
  const initialModel = structuredClone(initial);
  reconcileInitialProjection(initialModel);
  activateSharedProjection(initialModel);
  activateGroupProjection(initialModel, initialModel.activeGroupId);
  return createStore<AutoscheduleStoreState>()(
    immer((set, get) => {
      let dirty = false;
      let exportedFingerprint = exportFingerprint(initialModel);
      const prepareReplacement = (state: AppState) => {
        const next = structuredClone(state);
        syncActiveGroupProjection(next);
        options.validateMutation?.(get().model, next);
        return next;
      };
      const persistCandidate = (candidate: AppState) => {
        const before = get().model;
        const adopt = (result: StateSaveResult) => {
          // An older completed write must never replace newer in-memory edits.
          if (get().model !== before)
            throw new Error(
              "保存期间页面资料已改变，未覆盖当前修改，请重新保存。"
            );
          set({ model: result.state });
          dirty = false;
          return result;
        };
        const result = options.persistence.save(candidate);
        return result instanceof Promise ? result.then(adopt) : adopt(result);
      };
      const command: StateCommand = <T>(operation: (state: AppState) => T) => {
        let result!: T;
        set((store) => {
          result = operation(store.model);
          syncActiveGroupProjection(store.model);
          options.validateMutation?.(get().model, store.model);
        });
        dirty = true;
        return result;
      };
      return {
        model: initialModel,
        configuration: createConfigurationCommands(command),
        policy: createPolicyCommands(command),
        schedule: createScheduleCommands(command),
        records: createRecordsCommands(command),
        replaceModel: (state) => {
          const next = prepareReplacement(state);
          dirty = false;
          set({ model: next });
        },
        replaceModelAndPersist: (state) =>
          persistCandidate(prepareReplacement(state)),
        switchGroup: (groupId) => {
          if (groupId === get().model.activeGroupId) return true;
          let switched = false;
          set((store) => {
            syncActiveGroupProjection(store.model);
            activateGroupProjection(store.model, groupId);
            options.validateMutation?.(get().model, store.model);
            switched = true;
          });
          dirty = true;
          return switched;
        },
        isDirty: () => dirty,
        hasUnexportedChanges: () =>
          exportFingerprint(get().model) !== exportedFingerprint,
        markExported: () => {
          exportedFingerprint = exportFingerprint(get().model);
        },
        persist: () => {
          set((store) => syncActiveGroupProjection(store.model));
          return persistCandidate(get().model);
        },
        saveFlightIdentities: (identities, fingerprint) => {
          const candidate = produce(get().model, (model) => {
            const change = applyFlightIdentityChange(
              model,
              identities,
              fingerprint
            );
            if (!change.ok) throw new Error(change.message);
            syncActiveGroupProjection(model);
          });
          options.validateMutation?.(get().model, candidate);
          return persistCandidate(candidate);
        },
        savePolicySettings: (settings) => {
          const candidate = produce(get().model, (model) => {
            model.settings = structuredClone(settings);
            markActiveScheduleStale(model);
            syncActiveGroupProjection(model);
          });
          // Persist first: a storage failure must leave formal state untouched.
          options.validateMutation?.(get().model, candidate);
          return persistCandidate(candidate);
        },
        reset: () => {
          const next = createDefaultState();
          options.validateMutation?.(get().model, next);
          options.persistence.clear();
          set({ model: next });
          dirty = false;
        },
      };
    })
  );
}
