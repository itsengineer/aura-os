'use strict';

// ==============================================================================
// telemetry.js - privacy-first no-op telemetry for AURA
// ------------------------------------------------------------------------------
// AURA is a local-first open-source desktop app. This build does NOT send
// analytics, usage events, email addresses, device identifiers or onboarding
// steps to any remote server. The exported functions are intentionally inert
// so existing call sites stay backwards compatible without any network code.
// ==============================================================================

function init() { return false; }
function recordOpen() { return undefined; }
function endSession() { return undefined; }
function flush() { return Promise.resolve(); }
function recordRun() { return undefined; }
function recordOnboardingStep() { return undefined; }

module.exports = {
  init,
  recordOpen,
  endSession,
  flush,
  recordRun,
  recordOnboardingStep,
  disabled: true,
};
