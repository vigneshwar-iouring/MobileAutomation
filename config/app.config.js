// Single source of truth for the app package/activity used by the Regression (WDIO) stack.
// Mirrors the constants in config/appium.config.js.

// Package names for different environments
const beta = "com.iouring.globecapital";
const dev = "com.iouring.globecapital.dev";
const prod = "com.globecapital.prod";

// Activity names for different environments
const betaActivity = "com.iouring.globecapital.MainActivity";
// Verified on device: the prod package's launcher activity is still under com.iouring.globecapital.
const prodActivity = "com.iouring.globecapital.MainActivity";

// Pick the target build here (or with APP_ENV=beta|dev|prod). APP_PACKAGE / APP_ACTIVITY
// still override individually.
const ENVIRONMENTS = {
  beta: { appPackage: beta, appActivity: betaActivity },
  dev:  { appPackage: dev,  appActivity: betaActivity }, // dev and beta share the same activity
  prod: { appPackage: prod, appActivity: prodActivity },
};

const appEnv = process.env.APP_ENV || 'prod';
const selected = ENVIRONMENTS[appEnv];
if (!selected) {
  throw new Error(`Unknown APP_ENV "${appEnv}". Use "beta", "dev" or "prod".`);
}

module.exports = {
  APP_PACKAGE: process.env.APP_PACKAGE || selected.appPackage,
  APP_ACTIVITY: process.env.APP_ACTIVITY || selected.appActivity,
};
