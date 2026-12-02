import { GetPreviewFeedbackSchema, PublishPreviewSchema } from "@getpaseo/protocol/previews";
import type { PaseoToolDefinition, PaseoToolResult } from "../agent/tools/types.js";
import type { PreviewsService } from "./service.js";

function result(value: unknown): PaseoToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}

export function createPreviewTools(
  previews: Pick<PreviewsService, "publish" | "feedback">,
  callerAgentId?: string,
): PaseoToolDefinition[] {
  return [
    {
      name: "publish_preview",
      title: "Publish a preview for the owner",
      description:
        "Publish built output (web page, deck, image, PDF, or live URL) to the Previews gallery. Files are frozen immutably; reuse lineage for new versions, or share variantSet with distinct labels for A/B options. Owner comments arrive headed 'Preview feedback from the owner'. Publishing grants no ship, deploy, or send authority.",
      inputSchema: PublishPreviewSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) throw new Error("An agent-scoped caller identity is required");
        const version = await previews.publish(PublishPreviewSchema.parse(input), callerAgentId);
        return result({
          versionId: version.id,
          lineage: version.lineage,
          number: version.number,
          frozen: !version.liveUrl,
          next: "The owner can open it from the Previews gallery in Vorteo. Read their response with get_preview_feedback.",
        });
      },
    },
    {
      name: "get_preview_feedback",
      title: "Read the owner's preview feedback",
      description:
        "Read owner ratings, variant picks, approvals, and comments on this workspace's previews (filter by lineage or versionId, or omit for all). An approval covers only that exact version.",
      inputSchema: GetPreviewFeedbackSchema,
      handler: async (input) => {
        if (!callerAgentId?.trim()) throw new Error("An agent-scoped caller identity is required");
        return result(
          await previews.feedback(GetPreviewFeedbackSchema.parse(input), callerAgentId),
        );
      },
    },
  ];
}
