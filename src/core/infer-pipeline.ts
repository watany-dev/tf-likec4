import type { Inference } from "./infer-rules.js";
import type { Edge, EdgeKind } from "./ir.js";
import { itemsOf, textOf, valuesAt } from "./value.js";

interface Action {
  /** The key of the action's `configuration` that names its target. */
  readonly key: string;
  readonly kind: EdgeKind;
  /** Whether the target starts the pipeline, and not the pipeline the target. */
  readonly starts?: true;
}

/** What the actions of a CodePipeline name, by `<category>/<provider>`. */
const ACTIONS: Readonly<Record<string, Action>> = {
  "Approval/Manual": { key: "NotificationArn", kind: "publish" },
  "Build/CodeBuild": { key: "ProjectName", kind: "uses" },
  "Deploy/CodeDeploy": { key: "ApplicationName", kind: "deploy" },
  "Deploy/CodeDeployToECS": { key: "ApplicationName", kind: "deploy" },
  "Deploy/ECS": { key: "ServiceName", kind: "deploy" },
  "Deploy/S3": { key: "BucketName", kind: "deploy" },
  "Invoke/Lambda": { key: "FunctionName", kind: "invoke" },
  "Invoke/StepFunctions": { key: "StateMachineArn", kind: "invoke" },
  "Source/CodeCommit": { key: "RepositoryName", kind: "trigger", starts: true },
  "Source/ECR": { key: "RepositoryName", kind: "trigger", starts: true },
  "Source/S3": { key: "S3Bucket", kind: "trigger", starts: true },
  "Test/CodeBuild": { key: "ProjectName", kind: "uses" },
};

/** Relations of each CodePipeline with what its actions read, run and deploy. */
export function inferPipelines(inference: Inference): readonly Edge[] {
  const { graph } = inference;
  return graph.ofType("codepipeline").flatMap((pipeline) =>
    valuesAt(graph.body(pipeline), "stage.action")
      .flatMap(itemsOf)
      .flatMap((each) => {
        const [category, provider] = ["category", "provider"].map((name) => {
          const [value] = valuesAt(each, name);
          return value === undefined ? undefined : textOf(value);
        });
        const action = ACTIONS[`${category}/${provider}`];
        if (action === undefined) return [];
        const { key, kind, starts } = action;
        return valuesAt(each, `configuration.${key}`)
          .flatMap((value) => graph.targets(value, key))
          .flatMap(({ instance, certain }) =>
            inference.boxesOf(instance).flatMap((target) =>
              inference.boxesOf(pipeline).map((own): Edge => ({
                from: starts === true ? target : own,
                to: starts === true ? own : target,
                kind,
                via: "pipeline",
                confidence: certain ? "high" : "medium",
                evidence: [`${pipeline.block.address}: ${provider} ${key}`],
              })),
            ),
          );
      }),
  );
}
