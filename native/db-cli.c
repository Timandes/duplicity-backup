#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>
#ifdef __linux__
#include <dirent.h>
#include <sys/prctl.h>
#endif

/* A persistent, per-invocation supervisor owns all CLI descendants. Subreaping
 * includes double-forked GPG agents; parent death also initiates cleanup. */
static volatile sig_atomic_t stopped = 0;
static volatile sig_atomic_t cleaning = 0;
static void stop_handler(int signal_number) {
    if (!cleaning) stopped = signal_number;
}
static void pause_briefly(void) {
    struct timespec pause = {0, 10000000};
    nanosleep(&pause, NULL);
}
#ifdef __linux__
static void signal_children(int signal_number) {
    DIR *tasks = opendir("/proc/self/task");
    if (!tasks) return;
    struct dirent *entry;
    while ((entry = readdir(tasks))) {
        if (entry->d_name[0] < '0' || entry->d_name[0] > '9') continue;
        char name[512];
        int n = snprintf(name, sizeof(name), "/proc/self/task/%s/children", entry->d_name);
        if (n <= 0 || (size_t)n >= sizeof(name)) continue;
        FILE *file = fopen(name, "r");
        if (!file) continue;
        long pid;
        while (fscanf(file, "%ld", &pid) == 1) if (pid > 1) kill((pid_t)pid, signal_number);
        fclose(file);
    }
    closedir(tasks);
}
#endif
int main(int argc, char **argv) {
    if (argc < 2 || argv[1][0] != '/' || getpgrp() != getpid()) return 126;
    umask(0077);
    struct sigaction action;
    action.sa_handler = stop_handler;
    sigemptyset(&action.sa_mask);
    action.sa_flags = 0;
    sigaction(SIGTERM, &action, NULL);
    sigaction(SIGINT, &action, NULL);
#ifdef __linux__
    pid_t parent = getppid();
    if (parent <= 1 || prctl(PR_SET_CHILD_SUBREAPER, 1) || prctl(PR_SET_PDEATHSIG, SIGTERM)) return 126;
    if (getppid() != parent) return 126;
#endif
    /* Node records PID/start-time/cwd identity before allowing the CLI to run. */
    if (fcntl(5, F_GETFD) != -1) {
        char command;
        if (write(5, "ready\n", 6) != 6 || read(5, &command, 1) != 1 || command != 'G' || stopped) return 125;
        close(5);
    }
    pid_t child = fork();
    if (child < 0) return 126;
    if (child == 0) {
        signal(SIGTERM, SIG_DFL);
        signal(SIGINT, SIG_DFL);
        execv(argv[1], argv + 1);
        _exit(errno == ENOENT ? 127 : 126);
    }
    int status = 0;
    while (!stopped) {
        pid_t result = waitpid(child, &status, WNOHANG);
        if (result == child) break;
        if (result < 0 && errno != EINTR) { status = 126 << 8; break; }
        pause_briefly();
    }
    int cancelled = stopped;
    cleaning = 1;
    /* Same-session children receive TERM first; detached/adopted children are
     * subsequently signalled via this supervisor's own kernel child lists. */
    kill(-getpgrp(), SIGTERM);
    for (int i = 0; i < 30; i++) {
#ifdef __linux__
        signal_children(SIGTERM);
#endif
        int state;
        pid_t result = waitpid(-1, &state, WNOHANG);
        if (result < 0 && errno == ECHILD) goto done;
        if (result == child && !cancelled) status = state;
        pause_briefly();
    }
#ifdef __linux__
    for (;;) {
        signal_children(SIGKILL);
        int state;
        pid_t result = waitpid(-1, &state, WNOHANG);
        if (result < 0 && errno == ECHILD) break;
        if (result == child && !cancelled) status = state;
        pause_briefly();
    }
#else
    kill(child, SIGKILL);
    while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {}
#endif
done:
    if (cancelled) return 128 + cancelled;
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
