import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { useState } from "react";

import { useAudioAvailability } from "@/hooks/use-audio-availability";
import { installDom, type DomEnv } from "@/tests/helpers/dom";
import service from "@/utils/requests/service";

let dom: DomEnv;
beforeAll(async () => {
  dom = await installDom();
});
afterAll(() => dom.restore());

test("添加音频且查询失败时，现有失效音色仍保持失效", async () => {
  const post = spyOn(service, "post");
  post
    .mockResolvedValueOnce({ unavailable_ids: [7101] })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ unavailable_ids: [7102] });
  function Probe() {
    const [ids, setIds] = useState(["7101"]);
    const unavailable = useAudioAvailability(ids, true);
    return (
      <>
        <button onClick={() => setIds(["7101", "7102"])}>添加音频</button>
        <output>{[...unavailable].join(",")}</output>
      </>
    );
  }
  const mounted = await dom.mount(<Probe />);
  try {
    const unavailableIds = () => mounted.container.querySelector("output")?.textContent;
    expect(unavailableIds()).toBe("7101");
    await dom.click(mounted.container.querySelector("button"));
    expect(unavailableIds()).toBe("7101");
    await dom.act(async () => {
      dom.win.document.dispatchEvent(new dom.win.Event("visibilitychange"));
    });
    expect(unavailableIds()).toBe("7102");
  } finally {
    await mounted.unmount();
    post.mockRestore();
  }
});
