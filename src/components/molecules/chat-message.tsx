"use client";

import type { UIMessage } from "ai";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import { toolPartLabel } from "./chat-message-part";

interface Props {
  message: UIMessage;
}

export function ChatMessage({ message }: Props) {
  const isUser = message.role === "user";

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "min-w-0 max-w-full rounded-xl px-3.5 py-2.5 text-sm leading-relaxed break-words",
          isUser ? "max-w-[88%] bg-primary text-primary-foreground" : "w-full bg-muted/55",
        )}
      >
        {message.parts.map((part, i) => {
          if (part.type === "text") {
            return (
              isUser ? <p key={i} className="whitespace-pre-wrap">{part.text}</p> :
                <div key={i} className="space-y-2 [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_h1]:text-base [&_h2]:text-base [&_h3]:font-semibold [&_h1]:font-semibold [&_h2]:font-semibold [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_table]:text-xs [&_td]:border-b [&_td]:p-2 [&_th]:border-b [&_th]:p-2 [&_ul]:list-disc [&_ul]:pl-5">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    skipHtml
                    disallowedElements={["img", "input"]}
                    components={{ table: ({ children }) => (
                      <div className="max-w-full overflow-x-auto"><table className="w-full">{children}</table></div>
                    ) }}
                  >
                    {part.text}
                  </ReactMarkdown>
                </div>
            );
          }
          const toolLabel = toolPartLabel(part);
          if (toolLabel) {
            return (
              <p key={i} className="text-xs text-muted-foreground italic">
                {toolLabel}
              </p>
            );
          }
          return null;
        })}
      </div>
    </div>
  );
}
