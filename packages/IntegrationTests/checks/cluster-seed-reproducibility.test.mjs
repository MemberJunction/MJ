import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CLUSTER_SEED_WORLD, countSeededClusterSeedWorldRecords } from '../world/cluster-seed-reproducibility-world.mjs';
import { runClusterSeedReproducibilityCheck } from './cluster-seed-reproducibility.check.mjs';

function createInMemoryWorldDb(platform) {
    const companies = new Map();
    const roles = new Map();
    const users = new Map();
    const userRoles = [];
    const entityPermissions = [];
    const clusterAnalyses = new Map();
    const clusterAnalysisClusters = new Map();
    let closed = false;

    const parseTupleValues = (valuesSql) => {
        const out = [];
        let current = '';
        let inString = false;
        for (let i = 0; i < valuesSql.length; i++) {
            const ch = valuesSql[i];
            if (ch === "'") {
                if (inString && valuesSql[i + 1] === "'") {
                    current += "'";
                    i++;
                } else if (inString) {
                    out.push(current);
                    current = '';
                    inString = false;
                } else {
                    current = '';
                    inString = true;
                }
                continue;
            }
            if (!inString) {
                if (ch === ',') {
                    const trimmed = current.trim();
                    if (trimmed.length > 0) {
                        if (trimmed === 'NULL') out.push(null);
                        else if (trimmed === 'TRUE' || trimmed === '1') out.push(true);
                        else if (trimmed === 'FALSE' || trimmed === '0') out.push(false);
                        else out.push(Number.isNaN(Number(trimmed)) ? trimmed : Number(trimmed));
                        current = '';
                    }
                } else {
                    current += ch;
                }
            } else {
                current += ch;
            }
        }
        const tail = current.trim();
        if (tail.length > 0) {
            if (tail === 'NULL') out.push(null);
            else if (tail === 'TRUE' || tail === '1') out.push(true);
            else if (tail === 'FALSE' || tail === '0') out.push(false);
            else out.push(Number.isNaN(Number(tail)) ? tail : Number(tail));
        }
        return out;
    };

    return {
        platform,
        get isClosed() {
            return closed;
        },
        async query(sqlText) {
            if (sqlText.startsWith('DELETE FROM')) {
                if (sqlText.includes('ClusterAnalysisCluster')) clusterAnalysisClusters.clear();
                else if (sqlText.includes('ClusterAnalysis')) clusterAnalyses.clear();
                else if (sqlText.includes('EntityPermission')) entityPermissions.length = 0;
                else if (sqlText.includes('UserRole')) userRoles.length = 0;
                else if (sqlText.includes('User')) users.clear();
                else if (sqlText.includes('Role')) roles.clear();
                else if (sqlText.includes('Company')) companies.clear();
                return [];
            }

            if ((sqlText.includes('FROM') && sqlText.includes('Entity"')) || sqlText.includes('FROM [__mj].[Entity]')) {
                return [
                    { ID: 'ent-cluster-analysis', Name: 'MJ: Cluster Analysis' },
                    { ID: 'ent-cluster-analysis-clusters', Name: 'MJ: Cluster Analysis Clusters' },
                    { ID: 'ent-companies', Name: 'MJ: Companies' },
                ];
            }

            if (sqlText.startsWith('INSERT INTO')) {
                const valuesMatch = sqlText.match(/VALUES \((.*)\)$/s);
                const vals = valuesMatch ? parseTupleValues(valuesMatch[1]) : [];
                if (sqlText.includes('ClusterAnalysisCluster')) {
                    clusterAnalysisClusters.set(String(vals[0]), {
                        ID: vals[0],
                        ClusterAnalysisID: vals[1],
                        ClusterIndex: vals[2],
                        Label: vals[3],
                        MemberCount: vals[4],
                        Color: vals[5],
                        IsUserEdited: Boolean(vals[6]),
                    });
                } else if (sqlText.includes('ClusterAnalysis')) {
                    clusterAnalyses.set(String(vals[0]), {
                        ID: vals[0],
                        Name: vals[1],
                        UserID: vals[3] && String(sqlText).includes('Description') ? vals[3] : vals[2],
                        EntityID: String(sqlText).includes('Description') ? vals[4] : vals[3],
                        Algorithm: String(sqlText).includes('Description') ? vals[5] : vals[4],
                        Configuration: String(sqlText).includes('Description') ? vals[6] : vals[5],
                        Metrics: String(sqlText).includes('Description') ? vals[7] : vals[6],
                        ProjectedPoints: String(sqlText).includes('Description') ? vals[8] : vals[7],
                        Status: String(sqlText).includes('Description') ? vals[9] : vals[8],
                    });
                } else if (sqlText.includes('EntityPermission')) {
                    entityPermissions.push({
                        EntityID: vals[0],
                        RoleID: vals[1],
                        CanRead: Boolean(vals[2]),
                        CanCreate: Boolean(vals[3]),
                        CanUpdate: Boolean(vals[4]),
                        CanDelete: Boolean(vals[5]),
                    });
                } else if (sqlText.includes('UserRole')) {
                    userRoles.push({ UserID: vals[0], RoleID: vals[1] });
                } else if (sqlText.includes('Company')) {
                    companies.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                } else if (sqlText.includes('Role')) {
                    roles.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                } else if (sqlText.includes('User')) {
                    users.set(String(vals[0]), { ID: vals[0], Name: vals[1] });
                }
                return [];
            }

            if (sqlText.startsWith('SELECT') && sqlText.includes('EntityPermission')) {
                return entityPermissions;
            }
            if (sqlText.startsWith('SELECT') && sqlText.includes('ClusterAnalysis')) {
                const idMatch = sqlText.match(/=\s*'([^']+)'/);
                const id = idMatch ? idMatch[1] : null;
                const row = id ? clusterAnalyses.get(id) : null;
                return row ? [row] : [];
            }
            return [];
        },
        async close() {
            closed = true;
        },
    };
}

describe('Cluster Seed Reproducibility & Sampled Silhouette Integration Check', () => {
    it('seeds >= 20 multi-entity records across Companies, Roles, EntityPermissions, Users, and ClusterAnalysis', () => {
        assert.ok(countSeededClusterSeedWorldRecords() >= 20);
        assert.equal(CLUSTER_SEED_WORLD.companies.length, 3);
        assert.equal(CLUSTER_SEED_WORLD.users.length, 4);
    });

    it('executes full functional and adversarial checks for SQL Server dialect', async () => {
        const db = createInMemoryWorldDb('sqlserver');
        const result = await runClusterSeedReproducibilityCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 10);
        assert.equal(db.isClosed, true);
    });

    it('executes full functional and adversarial checks for PostgreSQL dialect', async () => {
        const db = createInMemoryWorldDb('postgresql');
        const result = await runClusterSeedReproducibilityCheck(db);
        assert.equal(result.passed, true);
        assert.equal(result.assertionsPassed, 10);
        assert.equal(db.isClosed, true);
    });
});
