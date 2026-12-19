#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MAX_ITEMS 100

void print_json_str(const char *s) {
    putchar('"');
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"') printf("\\\"");
        else if (c == '\\') printf("\\\\");
        else if (c == '\b') printf("\\b");
        else if (c == '\f') printf("\\f");
        else if (c == '\n') printf("\\n");
        else if (c == '\r') printf("\\r");
        else if (c == '\t') printf("\\t");
        else if (c >= 0x20) putchar(c);
    }
    putchar('"');
}

/* ---------- 1. Emergency Queue (Min-Heap) ---------- */
typedef struct {
    int priority;
    char name[64];
} HeapNode;

void run_heap(int argc, char *argv[]) {
    HeapNode heap[MAX_ITEMS];
    int n = 0;
    if (argc >= 4 && strlen(argv[3]) > 0) {
        char buf[2048];
        strncpy(buf, argv[3], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok && n < MAX_ITEMS) {
            char *colon = strchr(tok, ':');
            if (colon) {
                *colon = '\0';
                heap[n].priority = atoi(tok);
                strncpy(heap[n].name, colon + 1, 63);
                heap[n].name[63] = '\0';
                n++;
            }
            tok = strtok(NULL, ",");
        }
    }

    const char *op = (argc >= 3) ? argv[2] : "list";
    printf("{\"steps\":[");
    int first_step = 1;

    if (strcmp(op, "push") == 0 && argc >= 6) {
        if (n < MAX_ITEMS) {
            int prio = atoi(argv[4]);
            const char *name = argv[5];
            heap[n].priority = prio;
            strncpy(heap[n].name, name, 63);
            heap[n].name[63] = '\0';
            int idx = n++;
            if (!first_step) printf(",");
            printf("\"Inserted (%d: ", prio);
            for (const char *p = heap[idx].name; *p; p++) {
                if (*p != '"' && *p != '\\' && (unsigned char)*p >= 0x20) putchar(*p);
            }
            printf(") at index %d\"", idx);
            first_step = 0;

            while (idx > 0) {
                int parent = (idx - 1) / 2;
                if (heap[parent].priority > heap[idx].priority) {
                    HeapNode tmp = heap[parent];
                    heap[parent] = heap[idx];
                    heap[idx] = tmp;
                    if (!first_step) printf(",");
                    printf("\"Swapped index %d with parent %d\"", idx, parent);
                    first_step = 0;
                    idx = parent;
                } else {
                    break;
                }
            }
        } else {
            printf("\"Emergency queue full (max %d)\"", MAX_ITEMS);
        }
    } else if (strcmp(op, "pop") == 0 && n > 0) {
        HeapNode minNode = heap[0];
        if (!first_step) printf(",");
        printf("\"Removed highest-priority emergency: (%d: ", minNode.priority);
        for (const char *p = minNode.name; *p; p++) {
            if (*p != '"' && *p != '\\' && (unsigned char)*p >= 0x20) putchar(*p);
        }
        printf(")\"");
        first_step = 0;
        heap[0] = heap[--n];
        int idx = 0;
        while (1) {
            int left = 2 * idx + 1, right = 2 * idx + 2, smallest = idx;
            if (left < n && heap[left].priority < heap[smallest].priority) smallest = left;
            if (right < n && heap[right].priority < heap[smallest].priority) smallest = right;
            if (smallest != idx) {
                HeapNode tmp = heap[idx];
                heap[idx] = heap[smallest];
                heap[smallest] = tmp;
                if (!first_step) printf(",");
                printf("\"Heapify-down: swapped index %d with %d\"", idx, smallest);
                idx = smallest;
            } else {
                break;
            }
        }
    } else {
        printf("\"Listed %d emergency patients in min-heap\"", n);
    }

    printf("],\"result\":[");
    for (int i = 0; i < n; i++) {
        printf("{\"priority\":%d,\"name\":", heap[i].priority);
        print_json_str(heap[i].name);
        printf("}%s", (i < n - 1) ? "," : "");
    }
    printf("]}\n");
}

/* ---------- 2. OPD Token Queue (Linked List Queue) ---------- */
typedef struct QNode {
    int token;
    char name[64];
    struct QNode *next;
} QNode;

void run_queue(int argc, char *argv[]) {
    QNode *front = NULL, *rear = NULL;
    if (argc >= 4 && strlen(argv[3]) > 0) {
        char buf[2048];
        strncpy(buf, argv[3], sizeof(buf) - 1);
        buf[sizeof(buf) - 1] = '\0';
        char *tok = strtok(buf, ",");
        while (tok) {
            char *colon = strchr(tok, ':');
            if (colon) {
                *colon = '\0';
                QNode *node = (QNode *)malloc(sizeof(QNode));
                if (!node) break;
                node->token = atoi(tok);
                strncpy(node->name, colon + 1, 63);
                node->name[63] = '\0';
                node->next = NULL;
                if (!rear) front = rear = node;
                else { rear->next = node; rear = node; }
            }
            tok = strtok(NULL, ",");
        }
    }

    const char *op = (argc >= 3) ? argv[2] : "list";
    printf("{\"steps\":[");
    if (strcmp(op, "enqueue") == 0 && argc >= 6) {
        QNode *node = (QNode *)malloc(sizeof(QNode));
        if (node) {
            node->token = atoi(argv[4]);
            strncpy(node->name, argv[5], 63);
            node->name[63] = '\0';
            node->next = NULL;
            if (!rear) front = rear = node;
            else { rear->next = node; rear = node; }
            printf("\"Enqueued Token #%d (", node->token);
            for (const char *p = node->name; *p; p++) {
                if (*p != '"' && *p != '\\' && (unsigned char)*p >= 0x20) putchar(*p);
            }
            printf(") at rear of linked-list queue\"");
        }
    } else if (strcmp(op, "dequeue") == 0 && front != NULL) {
        QNode *tmp = front;
        printf("\"Dequeued Token #%d (", tmp->token);
        for (const char *p = tmp->name; *p; p++) {
            if (*p != '"' && *p != '\\' && (unsigned char)*p >= 0x20) putchar(*p);
        }
        printf(") from front of linked-list queue\"");
        front = front->next;
        if (!front) rear = NULL;
        free(tmp);
    } else {
        printf("\"Traversed OPD linked-list queue\"");
    }

    printf("],\"result\":[");
    QNode *curr = front;
    int first = 1;
    while (curr) {
        if (!first) printf(",");
        printf("{\"token\":%d,\"name\":", curr->token);
        print_json_str(curr->name);
        printf("}");
        first = 0;
        QNode *next = curr->next;
        free(curr);
        curr = next;
    }
    printf("]}\n");
}

int main(int argc, char *argv[]) {
    if (argc < 2) {
        printf("{\"error\":\"No command provided\"}\n");
        return 1;
    }
    const char *cmd = argv[1];
    if (strcmp(cmd, "heap") == 0) run_heap(argc, argv);
    else if (strcmp(cmd, "queue") == 0) run_queue(argc, argv);
    else {
        printf("{\"error\":\"Unknown command\"}\n");
        return 1;
    }
    return 0;
}
