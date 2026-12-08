"""Amazon Transcribe's output as speaker turns. The raw file has an entry for every word."""


def speaker_turns(output: dict) -> list[dict]:
    """Consecutive items of one speaker become one turn. spk_0 is speaker 1."""
    turns: list[dict] = []
    for item in output["results"]["items"]:
        speaker = int(item["speaker_label"].removeprefix("spk_")) + 1
        content = item["alternatives"][0]["content"]
        punctuation = item["type"] == "punctuation"  # has no start time and no space before it
        if turns and (punctuation or turns[-1]["speaker"] == speaker):
            turns[-1]["text"] += content if punctuation else f" {content}"
        else:
            start = float(item.get("start_time", 0))
            turns.append({"speaker": speaker, "start_seconds": start, "text": content})
    return turns
