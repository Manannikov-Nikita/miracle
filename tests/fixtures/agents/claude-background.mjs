import { createInterface } from "node:readline";
const emit = (message) => console.log(JSON.stringify(message));
const scenario = process.env.FIXTURE_WAIT;
let inputs = 0;
const output = "/tmp/claude/task.output";
const say = (text) =>
  emit({ type: "assistant", message: { content: [{ type: "text", text }] } });
const success = (uuid) =>
  emit({
    type: "result",
    subtype: "success",
    user_message_uuid: uuid,
    queued_turn_count: 0,
  });
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.type !== "user") return;
  inputs++;
  if (inputs === 1) {
    emit({ type: "system", subtype: "init", session_id: "fixture" });
    emit({
      type: "assistant",
      message: {
        content: [{ type: "tool_use", name: "Bash", id: "shell", input: {} }],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_type: "local_bash",
      task_id: "job",
    });
    emit({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "shell" }] },
      tool_use_result: {
        backgroundTaskId: "job",
        backgroundOutputPath: output,
      },
    });
    success(message.uuid);
  } else if (inputs === 2) {
    if (scenario !== "daemon") {
      const taskOutput = scenario === "task-output";
      emit({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              name: taskOutput ? "TaskOutput" : "Read",
              id: "poll",
              input: taskOutput ? { task_id: "job" } : { file_path: output },
            },
          ],
        },
      });
    }
    say("Second answer");
    success(message.uuid);
    if (scenario === "receipt" || scenario === "task-output")
      setTimeout(() => {
        emit({
          type: "system",
          subtype: "task_notification",
          task_id: "job",
          status: "completed",
        });
        emit({ type: "system", subtype: "init", session_id: "fixture" });
        say("Observed terminal output");
        success();
      }, 100);
  } else if (message.priority === "next") {
    say("Steer received");
    success(message.uuid);
  } else process.exit(12);
});
