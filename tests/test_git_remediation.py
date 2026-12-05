"""An approved fix of a change made in Git lands as a real commit in the world's local repository, after the
recorded history; a revert PR is a branch, a CI check and a merge by the approver; nothing else goes to Git."""

import json
from pathlib import Path

from twoleaf.adapters.fixtures import loader
from twoleaf.adapters.remediation.git import AGENT, SHA, GitRemediation, ident, safe
from twoleaf.app.config import FIXTURE_SETS

git = GitRemediation.git


def first_world(made_in_git: bool):
    """The first fixture with a change made in Git (or not), found from the data, never named."""
    for folder in dict.fromkeys(FIXTURE_SETS.values()):
        for f in sorted(Path(folder).glob("*.json")):
            if f.name == "index.json":
                continue
            data = loader.load(f)
            for r in data["revisions"]:
                if bool(SHA.fullmatch(r.commit_sha or "")) == made_in_git:
                    return f.stem, data, (GitRemediation.recorded(data, r.object, r.field) if made_in_git else r)
    raise AssertionError("no such fixture")


def step(kind, r):
    return {"id": "ACT-1", "kind": kind, "target": r.object,
            "params": {"fields": [{"field": r.field, "from": r.current_value, "to": r.previous_value}],
                       "commit": r.commit_sha}}


def incident(key):
    return {"id": "INC-T", "scenario_key": key, "approvals": {"ACT-1": {"by": "oncall@example.org"}}}


def test_an_approved_rollback_is_a_real_commit_after_the_recorded_history(tmp_path):
    key, data, r = first_world(True)
    g = GitRemediation(lambda _: data, tmp_path)
    out = g.apply(incident(key), step("roll_back", r), {})
    repo = Path(out["git"]["repo"])
    assert repo.parent == tmp_path and out["git"]["commit"] == git(repo, "rev-parse", "HEAD")
    history = git(repo, "log", "--format=%an|%s").splitlines()
    assert history[0].startswith(f"{AGENT[0]}|Revert {r.field}")
    assert any(h.startswith(f"{ident(r.author)[0]}|") for h in history[1:])  # the recorded change, by its author
    assert json.loads((repo / g.file_of(r)).read_text())[r.object][r.field] == r.previous_value
    body = git(repo, "log", "-1", "--format=%B")
    assert "Approved-by: oncall@example.org" in body and r.commit_sha in body
    diff = out["git"]["diff"].replace(" ", "")
    assert f"-{json.dumps(r.field)}:{json.dumps(r.current_value)}" in diff
    assert f"+{json.dumps(r.field)}:{json.dumps(r.previous_value)}" in diff
    # a job retried after a crash never commits the revert twice
    again = g.apply(incident(key), step("roll_back", r), out["live"])
    assert again["git"]["already"] and git(repo, "log", "--format=%H").splitlines()[0] == out["git"]["commit"]


def test_a_revert_pr_is_a_branch_with_a_ci_check_merged_by_the_approver(tmp_path):
    key, data, r = first_world(True)
    out = GitRemediation(lambda _: data, tmp_path).apply(incident(key), step("open_revert_pr", r), {})
    g, repo = out["git"], Path(out["git"]["repo"])
    assert g["ci"] == "passed" and g["branch"] in git(repo, "branch", "--format=%(refname:short)").split()
    assert git(repo, "rev-parse", "--abbrev-ref", "HEAD") == "main"
    parents = git(repo, "log", "-1", "--format=%P").split()
    assert len(parents) == 2 and g["commit"] in parents and g["merge"] == git(repo, "rev-parse", "HEAD")
    assert git(repo, "log", "-1", "--format=%an|%s") == f"oncall@example.org|Merge pull request #{g['pr']} " \
                                                         f"from {g['branch']}"
    assert git(repo, "diff", "--name-only", "HEAD^1", "HEAD").split() == g["files"]  # only the reverted file


def test_a_change_never_made_in_git_is_not_committed(tmp_path):
    key, data, r = first_world(False)
    out = GitRemediation(lambda _: data, tmp_path).apply(incident(key), step("roll_back", r), {})
    assert "git" not in out and "not committed to Git" in out["note"]
    assert not any(tmp_path.iterdir())


def test_untrusted_names_stay_inside_the_repository_folder(tmp_path):
    assert {safe(".."), safe(""), safe(".")} == {"_"} and "/" not in safe("../../etc")
    key, data, _ = first_world(True)
    repo = GitRemediation(lambda _: data, tmp_path).repo_for("../../" + key, data)
    assert repo.resolve().parent == tmp_path.resolve()


def test_history_reads_a_commit_whose_body_is_empty(tmp_path: Path):
    # str.strip() counts the \x1f/\x1e field separators as whitespace, so the last record lost its empty body field
    g = GitRemediation(lambda key: {}, tmp_path)
    repo = tmp_path / safe("world")
    repo.mkdir()
    g.git(repo, "init", "-q", "-b", "main")
    (repo / "a.txt").write_text("a\n")
    g.git(repo, "add", "a.txt")
    g.git(repo, "commit", "-q", "-m", "only a subject")
    h = g.history("world")
    assert [c["subject"] for c in h["commits"]] == ["only a subject"]
    assert h["commits"][0]["body"] == ""
