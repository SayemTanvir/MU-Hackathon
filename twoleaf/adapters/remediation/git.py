"""Remediation adapter: the simulated mesh, plus a real local Git repository for every fix of a change made in Git.

The change history names the repository, file and commit of each recorded change. For every replayed world
(scenario key) TWOLEAF rebuilds that history in <db folder>/infra-mesh/<world>/: a baseline, then one commit per
recorded commit, by its author, at its time. An approved fix then lands there as a real commit:
  roll_back       a field-level revert committed on main, so Git keeps matching what is live
  open_revert_pr  branch twoleaf/<incident>-<step>, the revert commit, a CI check (only the expected files
                  changed, each field holds its previous value), then a --no-ff merge into main by the approver
Only the fields named in the history are in each file (JSON, which is also valid YAML). A change that never was in
Git (a feature flag, a live kubectl patch, a deploy) changes the simulated mesh only, and the note says so.
Git runs with no global or system config, so no person's identity, hooks or commit signing leak in.
Verification still replays the stored traffic on the simulated mesh: there is no live cluster to sync to.
"""

import json
import os
import re
import shutil
import subprocess
from pathlib import Path

from twoleaf.adapters.remediation.simulated import SimulatedRemediation

AGENT = ("twoleaf-agent", "twoleaf-agent@twoleaf.local")
SEED = ("twoleaf-seed", "twoleaf-seed@twoleaf.local")
SHA = re.compile(r"[0-9a-f]{7,40}")  # "(no commit)", "(deploy)": the change was not made in Git


def safe(part: str) -> str:
    """One path segment from untrusted fixture text: never empty, '.', '..' or a separator."""
    s = re.sub(r"[^\w.-]", "_", part or "")
    return s if s.strip(".") else "_"


def ident(who: str | None) -> tuple[str, str]:
    raw = re.sub(r"[\r\n]", "", who or "").strip()
    if m := re.match(r"^([^<]+)<([^>]+)>$", raw):
        name = m.group(1).strip() or "unknown"
        email = re.sub(r"\s+", "", m.group(2).strip()) or "unknown@unknown"
        return name, email
    clean = re.sub(r"[<>]", "", raw).strip() or "unknown"
    if "@" in clean and " " not in clean:
        return clean, clean
    return clean, f"{safe(clean)}@unknown"


class GitRemediation(SimulatedRemediation):
    def __init__(self, load_data, root: Path):
        super().__init__(load_data)
        self.root = Path(root)

    @staticmethod
    def git(repo: Path, *args: str, author=AGENT, committer=None, when: str | None = None) -> str:
        committer = committer or author
        env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
               "GIT_AUTHOR_NAME": author[0], "GIT_AUTHOR_EMAIL": author[1],
               "GIT_COMMITTER_NAME": committer[0], "GIT_COMMITTER_EMAIL": committer[1]}
        if when:
            env["GIT_AUTHOR_DATE"] = env["GIT_COMMITTER_DATE"] = when
        return subprocess.run(["git", *args], cwd=repo, env=env, check=True, capture_output=True,
                              text=True).stdout.strip()

    @staticmethod
    def file_of(r) -> str:
        return "/".join(safe(p) for p in f"{r.repository}/{r.path}".split("/") if p)

    @staticmethod
    def read(repo: Path, rel: str) -> dict:
        f = repo / rel
        return json.loads(f.read_text()) if f.exists() else {}

    @staticmethod
    def write(repo: Path, rel: str, obj: str, field: str, value: str) -> None:
        f = repo / rel
        content = GitRemediation.read(repo, rel)
        content.setdefault(obj, {})[field] = value
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(json.dumps(content, indent=2, sort_keys=True) + "\n")

    def commit(self, repo: Path, message: str, *, allow_empty: bool = False, **who) -> str:
        self.git(repo, "add", "-A")
        flags = ("-q", "--allow-empty", "-m", message) if allow_empty else ("-q", "-m", message)
        self.git(repo, "commit", *flags, **who)
        return self.git(repo, "rev-parse", "HEAD")

    def repo_for(self, key: str, data: dict) -> Path:
        """The world's repository, built once from its Git history (in a temporary folder, then moved in)."""
        repo = self.root / safe(key)
        if (repo / ".git").exists():
            return repo
        tmp = self.root / f".{safe(key)}.building"
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True)
        self.git(tmp, "init", "-q", "-b", "main")
        in_git = sorted((r for r in data["revisions"] if SHA.fullmatch(r.commit_sha or "")),
                        key=lambda r: r.committed_at)
        if in_git:
            for r in reversed(in_git):  # each field at the value it had before its first recorded change
                self.write(tmp, self.file_of(r), r.object, r.field, r.previous_value)
            self.commit(tmp, "Baseline: every recorded field before its first recorded change\n\n"
                             "Rebuilt by TWOLEAF from the change history.", author=SEED,
                        when=in_git[0].committed_at.isoformat())
        commits: dict[str, list] = {}
        for r in in_git:
            commits.setdefault(r.commit_sha, []).append(r)
        for sha, revs in commits.items():
            for r in revs:
                self.write(tmp, self.file_of(r), r.object, r.field, r.current_value)
            r = revs[0]
            self.commit(tmp, f"{r.message or f'change {r.object}'}\n\nRecorded commit {sha} in {r.repository} "
                             f"({', '.join(x.id for x in revs)}).", allow_empty=True, author=ident(r.author),
                        when=r.committed_at.isoformat())
        if not in_git:
            self.git(tmp, "commit", "-q", "--allow-empty", "-m", "Empty: no recorded change was made in Git",
                     author=SEED)
        tmp.rename(repo)
        return repo

    @staticmethod
    def recorded(data: dict, target: str, field: str):
        """The latest change to this field that was made in Git, or None."""
        hits = [r for r in data["revisions"] if r.object == target and r.field == field
                and SHA.fullmatch(r.commit_sha or "")]
        return max(hits, key=lambda r: r.committed_at) if hits else None

    def apply(self, incident: dict, step: dict, live: dict) -> dict:
        result = super().apply(incident, step, live)
        fields = step.get("params", {}).get("fields", [])
        if step["kind"] not in ("roll_back", "open_revert_pr") or not fields:
            return result
        data = self.load_data(incident["scenario_key"])
        target = step.get("target")
        recs = {f["field"]: self.recorded(data, target, f["field"]) for f in fields}
        if not all(recs.values()):
            result["note"] += " · not committed to Git: the change history has no Git commit for this change"
            return result
        repo = self.repo_for(incident["scenario_key"], data)
        self.git(repo, "checkout", "-q", "-f", "main")  # drop what a crashed run wrote but never committed
        files = sorted({self.file_of(r) for r in recs.values()})
        done = all(self.read(repo, self.file_of(recs[f["field"]])).get(target, {}).get(f["field"]) == f["to"]
                   for f in fields)
        if done:  # a retried job after a crash: the revert is already on main, never commit it twice
            head = self.git(repo, "rev-parse", "HEAD")
            result["git"] = {"repo": str(repo), "branch": "main", "commit": head, "files": files, "already": True,
                             "diff": self.git(repo, "show", "--format=", head)[:4000]}
            result["note"] += f" · already in Git: main at {head[:7]}"
            return result
        approver = (incident.get("approvals", {}).get(step["id"]) or {}).get("by")
        change = ", ".join(f"{f['field']} {f['from']} -> {f['to']}" for f in fields)
        shas = sorted({r.commit_sha for r in recs.values()})
        message = (f"Revert {change} on {target}\n\n"
                   f"Field-level revert of recorded commit {', '.join(shas)} "
                   f"(\"{next(iter(recs.values())).message or 'no message'}\"), so later edits to the same file are kept.\n\n"
                   f"Incident: {incident['id']}\nAction: {step['id']} ({step['kind']})\n"
                   f"Approved-by: {approver or 'not required at this autonomy level'}")
        info = {"repo": str(repo), "files": files}
        if step["kind"] == "roll_back":
            for f in fields:
                self.write(repo, self.file_of(recs[f["field"]]), target, f["field"], f["to"])
            info.update(branch="main", commit=self.commit(repo, message))
            result["note"] += f" · committed to Git: {info['commit'][:7]} on main"
        else:
            pr = (result["live"].get("prs") or [{}])[-1].get("number")
            branch = f"twoleaf/{safe(incident['id'])}-{safe(step['id'])}"
            self.git(repo, "checkout", "-q", "-B", branch, "main")
            for f in fields:
                self.write(repo, self.file_of(recs[f["field"]]), target, f["field"], f["to"])
            commit = self.commit(repo, message)
            problems = self.ci(repo, branch, target, recs, fields, files)
            self.git(repo, "checkout", "-q", "main")
            if problems:
                raise RuntimeError(f"CI check failed on {branch}: {'; '.join(problems)}")
            self.git(repo, "merge", "-q", "--no-ff", branch, "-m",
                     f"Merge pull request #{pr} from {branch}\n\nRevert {change} on {target}",
                     author=ident(approver) if approver else AGENT)  # the person who approved merges it
            info.update(branch=branch, commit=commit, merge=self.git(repo, "rev-parse", "HEAD"), pr=pr,
                        ci="passed")
            result["note"] += (f" · in Git: branch {branch}, commit {commit[:7]}, CI passed, merged into main as "
                               f"{info['merge'][:7]}")
        info["diff"] = self.git(repo, "show", "--format=", info["commit"])[:4000]
        info["message"], info["author"] = message, AGENT[0]
        info["approver"] = approver
        result["git"] = info
        return result

    def history(self, key: str) -> dict | None:
        """The world's repository as it is on disk now: commits of every branch (newest first) and the branches."""
        repo = self.root / safe(key)
        if not (repo / ".git").exists():
            return {"repo": None, "commits": [], "branches": []}
        fmt = "%H%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b%x1e"
        commits = []
        for rec in self.git(repo, "log", "--all", "--topo-order", "-n", "40", f"--format={fmt}").split("\x1e"):
            if rec.strip():
                # git() strips its output, and str.strip() eats \x1f/\x1e too: the last record can lose empty fields
                sha, parents, name, email, at, subject, body = (rec.strip("\n").split("\x1f") + [""] * 7)[:7]
                files = self.git(repo, "show", "--name-only", "--format=", sha).split()
                diff = self.git(repo, "show", "--format=", "--first-parent", sha)[:4000]  # a merge: what it brought in
                commits.append({"sha": sha, "parents": parents.split(), "author": name, "email": email, "at": at,
                                "subject": subject, "body": body.strip(), "files": files, "diff": diff})
        branches = self.git(repo, "branch", "--format=%(refname:short)").split()
        return {"repo": str(repo), "commits": commits, "branches": branches}

    def publish(self, incident: dict, path: str, text: str, message: str, author: str) -> dict | None:
        """Commit one document (a postmortem) to main of the incident's world, by the person who asked for it."""
        data = self.load_data(incident["scenario_key"])
        repo = self.repo_for(incident["scenario_key"], data)
        self.git(repo, "checkout", "-q", "-f", "main")
        rel = "/".join(safe(p) for p in path.split("/") if p)
        f = repo / rel
        f.parent.mkdir(parents=True, exist_ok=True)
        if f.exists() and f.read_text() == text:
            return {"repo": str(repo), "path": rel, "commit": self.git(repo, "rev-parse", "HEAD"), "already": True}
        f.write_text(text)
        return {"repo": str(repo), "path": rel, "commit": self.commit(repo, message, author=ident(author))}

    def ci(self, repo: Path, branch: str, target: str, recs: dict, fields: list, files: list) -> list[str]:
        """The pull request's check: it touches only the expected files and every field holds its previous value."""
        problems = []
        changed = sorted(self.git(repo, "diff", "--name-only", f"main...{branch}").split())
        if changed != files:
            problems.append(f"changed {changed}, expected only {files}")
        for f in fields:
            content = json.loads(self.git(repo, "show", f"{branch}:{self.file_of(recs[f['field']])}"))
            if content.get(target, {}).get(f["field"]) != f["to"]:
                problems.append(f"{f['field']} is not {f['to']}")
        return problems
