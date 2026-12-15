// SAFETY: @workflow:WF-01 @deployed
import { WF_01_SCENARIO } from "./WF-01.scenario.mjs";

export function verifyWorkflowScenario() {
	return WF_01_SCENARIO.id === "WF-01" && WF_01_SCENARIO.routes.length > 0;
}
