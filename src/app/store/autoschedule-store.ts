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
  switchGroup(groupId: ScheduleGroupId): boolean;
  isDirty(): boolean;
  hasUnexportedChanges(): boolean;
  markExported(): void;
  persist(): StateSaveResult;
  savePolicySettings(settings: ScheduleSettings): StateSaveResult;
  saveFlightIdentities(
    identities: FlightIdentity[],
    fingerprint: string
  ): StateSaveResult;
  reset(): void;
}

export type AutoscheduleStore = StoreApi<AutoscheduleStoreState>;

export interface AutoscheduleStatePersistence {
  load(): AppState;
  save(state: AppState): StateSaveResult;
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
          const next = structuredClone(state);
          syncActiveGroupProjection(next);
          options.validateMutation?.(get().model, next);
          dirty = false;
          set({ model: next });
        },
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
          const result = options.persistence.save(get().model);
          set({ model: result.state });
          dirty = false;
          return result;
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
          const result = options.persistence.save(candidate);
          set({ model: result.state });
          dirty = false;
          return result;
        },
        savePolicySettings: (settings) => {
          const candidate = produce(get().model, (model) => {
            model.settings = structuredClone(settings);
            markActiveScheduleStale(model);
            syncActiveGroupProjection(model);
          });
          // Persist first: a storage failure must leave formal state untouched.
          options.validateMutation?.(get().model, candidate);
          const result = options.persistence.save(candidate);
          set({ model: result.state });
          dirty = false;
          return result;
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
