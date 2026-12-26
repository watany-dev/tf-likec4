// An app writes `defineConfig({ ... })` from "tf-likec4" here; this repository has no built package to import.
export default {
  plans: {
    "prod/network": { plan: "plans/prod/network.json", source: "network" },
    "prod/app": { plan: "plans/prod/app.json", source: "app" },
    "staging/network": { plan: "plans/staging/network.json", source: "network" },
    "staging/app": { plan: "plans/staging/app.json", source: "app" },
  },
  title: { "app.lambdaFunctionApp": "App" },
};
